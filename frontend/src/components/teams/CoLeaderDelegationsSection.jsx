import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AuthAlert from '../auth/AuthAlert.jsx';
import FormField from '../auth/FormField.jsx';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import EmptyState from '../EmptyState.jsx';
import Icon from '../Icon.jsx';
import SectionCard from '../SectionCard.jsx';
import {
  grantCoLeaderDelegation,
  listTeamDelegations,
  revokeCoLeaderDelegation,
} from '../../services/teamService.js';
import {
  CO_LEADER_DELEGATION_CATEGORY,
  formatDelegationCategory,
  formatDelegationEventType,
  formatDelegationPerson,
  formatDelegationTimestamp,
  getEligibleDelegationCandidates,
  loadTeamDelegationsData,
  partitionDelegations,
  submitGrantDelegationAction,
  submitRevokeDelegationAction,
} from '../../utils/coLeaderDelegationHelpers.js';
import './CoLeaderDelegationsSection.css';

function DelegationEventsList({ events = [], timezone = 'UTC' }) {
  if (!Array.isArray(events) || events.length === 0) {
    return null;
  }

  return (
    <div className="st-delegations__events">
      <div className="st-delegations__events-title">Delegation Events</div>
      <ul className="st-delegations__event-list">
        {events.map((ev, index) => {
          const timestamp = formatDelegationTimestamp(ev.createdAt, timezone);
          const actorLabel = formatDelegationPerson(
            ev.actorDisplayName,
            ev.actorUsername,
            ev.actorUserId,
          );
          const eventKey = ev.id ?? `${ev.eventType}-${ev.createdAt || index}`;

          return (
            <li key={eventKey} className="st-delegations__event-item">
              <div className="st-delegations__event-top">
                <Badge
                  variant={ev.eventType === 'granted' ? 'green' : 'neutral'}
                >
                  {formatDelegationEventType(ev.eventType)}
                </Badge>
                <span className="st-delegations__event-actor">
                  by {actorLabel}
                </span>
                {timestamp ? (
                  <span className="st-delegations__event-time">
                    {timestamp}
                  </span>
                ) : null}
              </div>
              {ev.reason ? (
                <p className="st-delegations__event-reason">
                  Reason: {ev.reason}
                </p>
              ) : null}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function CoLeaderDelegationsSection({
  team,
  members = [],
  currentUserId = null,
  capabilities,
  onSessionRequired,
}) {
  const teamId = team?.id;
  const teamTimezone = team?.timezone || 'UTC';
  const isTeamLeader = Boolean(capabilities?.isTeamLeader);
  const isTeamActive = Boolean(capabilities?.isActive);
  const isActiveMember = Boolean(capabilities?.isActiveMember);
  const canLoad = Boolean(teamId && isActiveMember);

  const [loadStatus, setLoadStatus] = useState('loading');
  const [hasLoaded, setHasLoaded] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [loadError, setLoadError] = useState(null);
  const [delegations, setDelegations] = useState([]);
  const [includeRevoked, setIncludeRevoked] = useState(true);
  const [feedbackBanner, setFeedbackBanner] = useState(null);

  const [selectedUserId, setSelectedUserId] = useState('');
  const [grantReason, setGrantReason] = useState('');
  const [grantErrors, setGrantErrors] = useState({});
  const [isGranting, setIsGranting] = useState(false);

  const [pendingRevokeDelegation, setPendingRevokeDelegation] = useState(null);
  const [revokeReason, setRevokeReason] = useState('');
  const [revokeErrors, setRevokeErrors] = useState({});
  const [isRevoking, setIsRevoking] = useState(false);

  const isMountedRef = useRef(true);
  const latestRequestIdRef = useRef(0);
  const mutationLockRef = useRef(false);
  const revokeTriggerRefs = useRef({});
  const revokeReasonInputRef = useRef(null);
  const grantSelectRef = useRef(null);
  const pendingFocusRef = useRef(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      latestRequestIdRef.current += 1;
    };
  }, []);

  useEffect(() => {
    if (!canLoad) {
      return undefined;
    }

    let ignore = false;
    const requestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = requestId;

    loadTeamDelegationsData({
      teamId,
      isTeamLeader,
      includeRevoked: isTeamLeader,
      currentUserId,
      listTeamDelegationsFn: listTeamDelegations,
    }).then((result) => {
      if (
        ignore ||
        !isMountedRef.current ||
        latestRequestIdRef.current !== requestId
      ) {
        return;
      }

      if (!result.ok) {
        setLoadError(result.error);
        setLoadStatus('error');
        setHasLoaded(true);
        if (result.error?.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setDelegations(result.delegations);
      setLoadError(null);
      setLoadStatus('ready');
      setHasLoaded(true);
    });

    return () => {
      ignore = true;
      latestRequestIdRef.current += 1;
    };
  }, [canLoad, teamId, isTeamLeader, currentUserId, onSessionRequired]);

  useEffect(() => {
    if (pendingRevokeDelegation) {
      revokeReasonInputRef.current?.focus();
    }
  }, [pendingRevokeDelegation]);

  useEffect(() => {
    if (pendingRevokeDelegation) {
      return;
    }
    const target = pendingFocusRef.current;
    if (!target) {
      return;
    }
    pendingFocusRef.current = null;

    if (target.type === 'revoke-trigger') {
      const node = revokeTriggerRefs.current[target.userId];
      if (node instanceof HTMLElement) {
        node.scrollIntoView?.({ block: 'nearest' });
        node.focus();
      }
    }
  }, [pendingRevokeDelegation, loadStatus]);

  const reloadDelegations = useCallback(
    async ({ includeRevokedOverride = includeRevoked } = {}) => {
      if (!canLoad) {
        return { ok: false };
      }

      const requestId = latestRequestIdRef.current + 1;
      latestRequestIdRef.current = requestId;

      setPendingRevokeDelegation(null);
      setRevokeReason('');
      setRevokeErrors({});
      setLoadError(null);
      if (hasLoaded && loadStatus === 'ready') {
        setIsRefreshing(true);
      } else {
        setLoadStatus('loading');
      }

      const result = await loadTeamDelegationsData({
        teamId,
        isTeamLeader,
        includeRevoked: isTeamLeader ? Boolean(includeRevokedOverride) : false,
        currentUserId,
        listTeamDelegationsFn: listTeamDelegations,
      });

      if (!isMountedRef.current || latestRequestIdRef.current !== requestId) {
        return { ok: false, stale: true };
      }

      setIsRefreshing(false);
      setHasLoaded(true);

      if (!result.ok) {
        setLoadError(result.error);
        setLoadStatus('error');
        if (result.error?.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return result;
      }

      setDelegations(result.delegations);
      setLoadError(null);
      setLoadStatus('ready');
      return result;
    },
    [
      canLoad,
      hasLoaded,
      loadStatus,
      teamId,
      isTeamLeader,
      includeRevoked,
      currentUserId,
      onSessionRequired,
    ],
  );

  const refreshDelegationsAfterMutation = useCallback(
    async (fallbackDelegation) => {
      const requestId = latestRequestIdRef.current + 1;
      latestRequestIdRef.current = requestId;

      const refreshRes = await loadTeamDelegationsData({
        teamId,
        isTeamLeader,
        includeRevoked: isTeamLeader ? includeRevoked : false,
        currentUserId,
        listTeamDelegationsFn: listTeamDelegations,
      });

      if (!isMountedRef.current || latestRequestIdRef.current !== requestId) {
        return { ok: false, stale: true };
      }

      if (refreshRes.ok) {
        setDelegations(refreshRes.delegations);
        setLoadError(null);
        setLoadStatus('ready');
        return refreshRes;
      }

      if (fallbackDelegation) {
        setDelegations((prev) => {
          const withoutSame = prev.filter(
            (item) => Number(item.id) !== Number(fallbackDelegation.id),
          );
          if (fallbackDelegation.status !== 'active' && !includeRevoked) {
            return withoutSame;
          }
          return [fallbackDelegation, ...withoutSame];
        });
      }

      if (refreshRes.error?.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return refreshRes;
    },
    [teamId, isTeamLeader, includeRevoked, currentUserId, onSessionRequired],
  );

  const { activeDelegations, revokedDelegations, myActiveDelegation } = useMemo(
    () =>
      partitionDelegations(delegations, {
        isTeamLeader,
        currentUserId,
      }),
    [delegations, isTeamLeader, currentUserId],
  );

  const eligibleCandidates = useMemo(
    () => getEligibleDelegationCandidates(members, activeDelegations),
    [members, activeDelegations],
  );

  const handleToggleIncludeRevoked = async (event) => {
    const nextChecked = Boolean(event.target.checked);
    setIncludeRevoked(nextChecked);
    setFeedbackBanner(null);
    await reloadDelegations({ includeRevokedOverride: nextChecked });
  };

  const handleGrantSubmit = async (event) => {
    event.preventDefault();
    setFeedbackBanner(null);

    const result = await submitGrantDelegationAction({
      teamId,
      targetUserId: selectedUserId,
      category: CO_LEADER_DELEGATION_CATEGORY,
      reason: grantReason,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          if (isMountedRef.current) {
            setIsGranting(val);
          }
        },
      },
      grantCoLeaderDelegationFn: grantCoLeaderDelegation,
    });

    if (result.ignoredDuplicate || !isMountedRef.current) {
      return;
    }

    if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
      setGrantErrors(result.fieldErrors);
      if (result.fieldErrors.targetUserId) {
        grantSelectRef.current?.focus();
      }
      return;
    }

    if (!result.ok) {
      setGrantErrors({});
      setFeedbackBanner({
        variant: result.error.variant,
        role: 'alert',
        title: 'Could Not Grant Delegation',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return;
    }

    setGrantErrors({});
    setSelectedUserId('');
    setGrantReason('');

    await refreshDelegationsAfterMutation(result.delegation);
    if (!isMountedRef.current) {
      return;
    }

    const recipientName = result.delegation
      ? formatDelegationPerson(
          result.delegation.displayName,
          result.delegation.username,
          result.delegation.userId,
        )
      : 'Selected member';

    setFeedbackBanner({
      variant: 'green',
      role: 'status',
      title: 'Co-Leader Delegation Granted',
      message: `${recipientName} now holds active Workload Redistribution Co-Leader authority in ${team.name}.`,
    });
  };

  const openRevokeConfirmation = (delegation) => {
    if (isRevoking || isGranting) {
      return;
    }
    setFeedbackBanner(null);
    setRevokeErrors({});
    setRevokeReason('');
    setPendingRevokeDelegation(delegation);
  };

  const cancelRevokeConfirmation = () => {
    if (isRevoking) {
      return;
    }
    const targetUserId = pendingRevokeDelegation?.userId;
    pendingFocusRef.current = targetUserId
      ? { type: 'revoke-trigger', userId: targetUserId }
      : null;
    setPendingRevokeDelegation(null);
    setRevokeReason('');
    setRevokeErrors({});
  };

  const handleConfirmRevoke = async (event) => {
    event.preventDefault();
    if (!pendingRevokeDelegation) {
      return;
    }
    setFeedbackBanner(null);

    const target = pendingRevokeDelegation;
    const result = await submitRevokeDelegationAction({
      teamId,
      targetUserId: target.userId,
      category: target.category || CO_LEADER_DELEGATION_CATEGORY,
      reason: revokeReason,
      inFlightLock: {
        get current() {
          return mutationLockRef.current;
        },
        set current(val) {
          mutationLockRef.current = val;
          if (isMountedRef.current) {
            setIsRevoking(val);
          }
        },
      },
      revokeCoLeaderDelegationFn: revokeCoLeaderDelegation,
    });

    if (result.ignoredDuplicate || !isMountedRef.current) {
      return;
    }

    if (result.fieldErrors && Object.keys(result.fieldErrors).length > 0) {
      setRevokeErrors(result.fieldErrors);
      return;
    }

    if (!result.ok) {
      setRevokeErrors({});
      setFeedbackBanner({
        variant: result.error.variant,
        role: 'alert',
        title: 'Could Not Revoke Delegation',
        message: result.error.message,
      });
      if (result.error.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return;
    }

    pendingFocusRef.current = null;
    setPendingRevokeDelegation(null);
    setRevokeReason('');
    setRevokeErrors({});

    await refreshDelegationsAfterMutation(result.delegation);
    if (!isMountedRef.current) {
      return;
    }

    const targetLabel = formatDelegationPerson(
      target.displayName,
      target.username,
      target.userId,
    );
    setFeedbackBanner({
      variant: 'blue',
      role: 'status',
      title: 'Co-Leader Delegation Revoked',
      message: `${targetLabel} no longer holds active Workload Redistribution delegation in ${team.name}.`,
    });
  };

  if (!canLoad) {
    return (
      <SectionCard
        title="Co-Leader Delegations"
        subtitle="Workload redistribution authority management"
        action={<Icon name="users" size={18} />}
      >
        <AuthAlert variant="red" role="alert" title="Access Restricted">
          <p>
            Active team membership is required to view Co-Leader delegation
            information.
          </p>
        </AuthAlert>
      </SectionCard>
    );
  }

  const isBusyLoading = loadStatus === 'loading' || isRefreshing;

  const headerBadge =
    isBusyLoading ? (
      <Badge variant="blue">Loading</Badge>
    ) : isTeamLeader ? (
      <Badge variant={activeDelegations.length > 0 ? 'green' : 'neutral'}>
        {activeDelegations.length} Active
      </Badge>
    ) : (
      <Badge variant={myActiveDelegation ? 'green' : 'neutral'}>
        {myActiveDelegation ? 'Active Co-Leader' : 'No Active Delegation'}
      </Badge>
    );

  return (
    <SectionCard
      title="Co-Leader Delegations"
      subtitle={
        isTeamLeader
          ? 'Delegate limited Workload Redistribution authority to active Team Members and review delegation history'
          : 'Your active Workload Redistribution Co-Leader authority for this team'
      }
      action={
        <div className="st-delegations__header-actions">
          {headerBadge}
          <Button
            variant="secondary"
            size="sm"
            disabled={isBusyLoading}
            onClick={() => reloadDelegations()}
          >
            {isBusyLoading ? 'Refreshing...' : 'Refresh Delegations'}
          </Button>
        </div>
      }
    >
      <div className="st-delegations">
        {feedbackBanner ? (
          <AuthAlert
            variant={feedbackBanner.variant}
            role={feedbackBanner.role}
            title={feedbackBanner.title}
          >
            <p>{feedbackBanner.message}</p>
          </AuthAlert>
        ) : null}

        {loadStatus === 'loading' ? (
          <div className="st-delegations__status" role="status" aria-live="polite">
            Loading Co-Leader delegations...
          </div>
        ) : loadStatus === 'error' ? (
          <div className="st-delegations__error-block">
            <AuthAlert
              variant={loadError?.variant || 'red'}
              role="alert"
              title="Unable to Load Delegations"
            >
              <p>{loadError?.message}</p>
            </AuthAlert>
            <div>
              <Button
                variant="secondary"
                size="sm"
                onClick={() => reloadDelegations()}
              >
                Retry Loading Delegations
              </Button>
            </div>
          </div>
        ) : isTeamLeader ? (
          <div className="st-delegations__leader-view">
            {isTeamActive ? (
              <div className="st-delegations__grant-panel">
                <h3 className="st-delegations__subsection-title">
                  Grant Co-Leader Delegation
                </h3>
                {eligibleCandidates.length === 0 ? (
                  <p className="st-delegations__muted">
                    No eligible active Team Members are available for a new
                    Workload Redistribution delegation. Active Team Leaders
                    already hold full leader authority, and active delegations
                    must be revoked before re-granting.
                  </p>
                ) : (
                  <form
                    className="st-delegations__form"
                    onSubmit={handleGrantSubmit}
                    noValidate
                  >
                    <div className="st-delegations__form-grid">
                      <FormField
                        id="delegate-member-select"
                        label="Member to Delegate"
                        required
                        hint="Select an active Team Member without an active delegation."
                        error={grantErrors.targetUserId}
                      >
                        <select
                          ref={grantSelectRef}
                          id="delegate-member-select"
                          className="st-delegations__control"
                          value={selectedUserId}
                          disabled={isGranting}
                          aria-required="true"
                          aria-invalid={
                            grantErrors.targetUserId ? 'true' : undefined
                          }
                          aria-describedby={
                            grantErrors.targetUserId
                              ? 'delegate-member-select-error'
                              : 'delegate-member-select-hint'
                          }
                          onChange={(event) => {
                            setSelectedUserId(event.target.value);
                            if (grantErrors.targetUserId) {
                              setGrantErrors((prev) => ({
                                ...prev,
                                targetUserId: '',
                              }));
                            }
                          }}
                        >
                          <option value="">Choose a Team Member...</option>
                          {eligibleCandidates.map((member) => (
                            <option key={member.userId} value={member.userId}>
                              {member.displayName || member.username} (@
                              {member.username})
                            </option>
                          ))}
                        </select>
                      </FormField>

                      <FormField
                        id="delegate-category-input"
                        label="Delegation Category"
                        hint="Only workload_redistribution delegation is supported."
                        error={grantErrors.category}
                      >
                        <input
                          id="delegate-category-input"
                          type="text"
                          readOnly
                          className="st-delegations__control st-delegations__control--mono"
                          value={CO_LEADER_DELEGATION_CATEGORY}
                          aria-describedby={
                            grantErrors.category
                              ? 'delegate-category-input-error'
                              : 'delegate-category-input-hint'
                          }
                        />
                      </FormField>
                    </div>

                    <FormField
                      id="delegate-grant-reason"
                      label="Delegation Reason (Optional)"
                      hint="Maximum 500 characters."
                      error={grantErrors.reason}
                    >
                      <input
                        id="delegate-grant-reason"
                        type="text"
                        maxLength={500}
                        className="st-delegations__control"
                        value={grantReason}
                        disabled={isGranting}
                        placeholder="Optional context for audit log"
                        aria-invalid={grantErrors.reason ? 'true' : undefined}
                        aria-describedby={
                          grantErrors.reason
                            ? 'delegate-grant-reason-error'
                            : 'delegate-grant-reason-hint'
                        }
                        onChange={(event) => {
                          setGrantReason(event.target.value);
                          if (grantErrors.reason) {
                            setGrantErrors((prev) => ({
                              ...prev,
                              reason: '',
                            }));
                          }
                        }}
                      />
                    </FormField>

                    <div>
                      <Button
                        type="submit"
                        variant="primary"
                        size="sm"
                        disabled={isGranting}
                        aria-busy={isGranting}
                      >
                        {isGranting ? 'Granting...' : 'Grant Delegation'}
                      </Button>
                    </div>
                  </form>
                )}
              </div>
            ) : (
              <p className="st-delegations__muted">
                Delegation changes are disabled while this team is archived.
                Historical records remain available below.
              </p>
            )}

            <div className="st-delegations__toolbar">
              <h3 className="st-delegations__subsection-title">
                Active Delegations ({activeDelegations.length})
              </h3>
              <label className="st-delegations__checkbox-label">
                <input
                  type="checkbox"
                  checked={includeRevoked}
                  onChange={handleToggleIncludeRevoked}
                />
                <span>Include revoked history</span>
              </label>
            </div>

            {isRefreshing ? (
              <div className="st-delegations__status" role="status" aria-live="polite">
                Refreshing Co-Leader delegations...
              </div>
            ) : null}

            {activeDelegations.length === 0 ? (
              <EmptyState
                icon="users"
                title="No active Co-Leader delegations"
                description="No Team Members currently hold an active Workload Redistribution delegation."
              />
            ) : (
              <ul className="st-delegations__list">
                {activeDelegations.map((item) => {
                  const grantedAtLabel = formatDelegationTimestamp(
                    item.grantedAt,
                    teamTimezone,
                  );
                  const memberLabel = formatDelegationPerson(
                    item.displayName,
                    item.username,
                    item.userId,
                  );
                  const isTargetPendingRevoke =
                    pendingRevokeDelegation &&
                    Number(pendingRevokeDelegation.id) === Number(item.id);

                  return (
                    <li key={item.id} className="st-delegation-card">
                      <div className="st-delegation-card__main">
                        <div className="st-delegation-card__top">
                          <span className="st-delegation-card__member">
                            {memberLabel}
                          </span>
                          <Badge variant="green" dot>
                            Active
                          </Badge>
                          <Badge variant="blue">
                            {formatDelegationCategory(item.category)}
                          </Badge>
                          <code className="st-delegations__code">
                            {item.category}
                          </code>
                        </div>

                        <div className="st-delegation-card__meta">
                          <span>Team: {team.name}</span>
                          {item.grantedByName ? (
                            <span>Granted by {item.grantedByName}</span>
                          ) : null}
                          {grantedAtLabel ? (
                            <span>Granted {grantedAtLabel}</span>
                          ) : null}
                        </div>

                        <DelegationEventsList
                          events={item.events}
                          timezone={teamTimezone}
                        />
                      </div>

                      {isTeamActive ? (
                        <div className="st-delegation-card__actions">
                          <Button
                            ref={(el) => {
                              if (el) {
                                revokeTriggerRefs.current[item.userId] = el;
                              } else {
                                delete revokeTriggerRefs.current[item.userId];
                              }
                            }}
                            variant="danger"
                            size="sm"
                            disabled={
                              isGranting ||
                              (isRevoking && isTargetPendingRevoke)
                            }
                            onClick={() => openRevokeConfirmation(item)}
                          >
                            Revoke Delegation
                          </Button>
                        </div>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
            )}

            {pendingRevokeDelegation && isTeamActive ? (
              <form
                className="st-delegations__confirm-box"
                role="region"
                aria-label={`Confirm delegation revocation for ${formatDelegationPerson(
                  pendingRevokeDelegation.displayName,
                  pendingRevokeDelegation.username,
                  pendingRevokeDelegation.userId,
                )}`}
                onSubmit={handleConfirmRevoke}
                onKeyDown={(event) => {
                  if (event.key !== 'Escape') {
                    return;
                  }
                  event.preventDefault();
                  event.stopPropagation();
                  cancelRevokeConfirmation();
                }}
              >
                <h4 className="st-delegations__confirm-title">
                  Revoke Co-Leader Delegation for{' '}
                  {pendingRevokeDelegation.displayName ||
                    pendingRevokeDelegation.username}
                  ?
                </h4>
                <p className="st-delegations__muted">
                  This immediately ends their{' '}
                  <strong>{pendingRevokeDelegation.category}</strong>{' '}
                  Co-Leader authority in <strong>{team.name}</strong> while
                  preserving immutable event history.
                </p>

                <FormField
                  id="revoke-delegation-reason"
                  label="Revocation Reason (Optional)"
                  hint="Maximum 500 characters."
                  error={revokeErrors.reason}
                >
                  <input
                    ref={revokeReasonInputRef}
                    id="revoke-delegation-reason"
                    type="text"
                    maxLength={500}
                    className="st-delegations__control"
                    value={revokeReason}
                    disabled={isRevoking}
                    placeholder="Optional reason for audit log"
                    aria-invalid={revokeErrors.reason ? 'true' : undefined}
                    aria-describedby={
                      revokeErrors.reason
                        ? 'revoke-delegation-reason-error'
                        : 'revoke-delegation-reason-hint'
                    }
                    onChange={(event) => {
                      setRevokeReason(event.target.value);
                      if (revokeErrors.reason) {
                        setRevokeErrors((prev) => ({
                          ...prev,
                          reason: '',
                        }));
                      }
                    }}
                  />
                </FormField>

                <div className="st-delegations__confirm-actions">
                  <Button
                    type="submit"
                    variant="danger"
                    size="sm"
                    disabled={isRevoking}
                    aria-busy={isRevoking}
                  >
                    {isRevoking ? 'Revoking...' : 'Confirm Revoke'}
                  </Button>
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isRevoking}
                    onClick={cancelRevokeConfirmation}
                  >
                    Cancel
                  </Button>
                </div>
              </form>
            ) : null}

            {includeRevoked ? (
              <div className="st-delegations__history">
                <h3 className="st-delegations__subsection-title">
                  Revoked Delegation History ({revokedDelegations.length})
                </h3>
                {revokedDelegations.length === 0 ? (
                  <p className="st-delegations__muted">
                    No revoked delegations have been recorded for this team.
                  </p>
                ) : (
                  <ul className="st-delegations__list">
                    {revokedDelegations.map((item) => {
                      const grantedAtLabel = formatDelegationTimestamp(
                        item.grantedAt,
                        teamTimezone,
                      );
                      const revokedAtLabel = formatDelegationTimestamp(
                        item.revokedAt,
                        teamTimezone,
                      );
                      const memberLabel = formatDelegationPerson(
                        item.displayName,
                        item.username,
                        item.userId,
                      );

                      return (
                        <li
                          key={item.id}
                          className="st-delegation-card st-delegation-card--revoked"
                        >
                          <div className="st-delegation-card__main">
                            <div className="st-delegation-card__top">
                              <span className="st-delegation-card__member">
                                {memberLabel}
                              </span>
                              <Badge variant="neutral">Revoked</Badge>
                              <Badge variant="blue">
                                {formatDelegationCategory(item.category)}
                              </Badge>
                              <code className="st-delegations__code">
                                {item.category}
                              </code>
                            </div>

                            <div className="st-delegation-card__meta">
                              {item.grantedByName ? (
                                <span>Granted by {item.grantedByName}</span>
                              ) : null}
                              {grantedAtLabel ? (
                                <span>Granted {grantedAtLabel}</span>
                              ) : null}
                              {item.revokedByName ? (
                                <span>Revoked by {item.revokedByName}</span>
                              ) : null}
                              {revokedAtLabel ? (
                                <span>Revoked {revokedAtLabel}</span>
                              ) : null}
                            </div>

                            {item.revokeReason ? (
                              <p className="st-delegations__revoke-reason">
                                Revocation reason: {item.revokeReason}
                              </p>
                            ) : null}

                            <DelegationEventsList
                              events={item.events}
                              timezone={teamTimezone}
                            />
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            ) : null}
          </div>
        ) : myActiveDelegation ? (
          <div
            className="st-delegations__self-view"
            role="region"
            aria-label="Your Co-Leader Delegation"
          >
            <div className="st-delegation-card">
              <div className="st-delegation-card__main">
                <div className="st-delegation-card__top">
                  <span className="st-delegation-card__member">
                    Your Delegated Co-Leader Authority
                  </span>
                  <Badge variant="green" dot>
                    Active
                  </Badge>
                  <Badge variant="blue">
                    {formatDelegationCategory(myActiveDelegation.category)}
                  </Badge>
                  <code className="st-delegations__code">
                    {myActiveDelegation.category}
                  </code>
                </div>

                <dl className="st-delegations__self-dl">
                  <div>
                    <dt>Team</dt>
                    <dd>{team.name}</dd>
                  </div>
                  <div>
                    <dt>Delegated Category</dt>
                    <dd>
                      {formatDelegationCategory(myActiveDelegation.category)} (
                      <code className="st-delegations__code">
                        {myActiveDelegation.category}
                      </code>
                      )
                    </dd>
                  </div>
                  <div>
                    <dt>Status</dt>
                    <dd>Active</dd>
                  </div>
                  {myActiveDelegation.grantedByName ? (
                    <div>
                      <dt>Granted By</dt>
                      <dd>{myActiveDelegation.grantedByName}</dd>
                    </div>
                  ) : null}
                  {myActiveDelegation.grantedAt ? (
                    <div>
                      <dt>Granted At</dt>
                      <dd>
                        {formatDelegationTimestamp(
                          myActiveDelegation.grantedAt,
                          teamTimezone,
                        )}
                      </dd>
                    </div>
                  ) : null}
                </dl>

                <p className="st-delegations__muted">
                  This delegation authorizes Workload Redistribution within{' '}
                  <strong>{team.name}</strong>. Other members&apos; delegations
                  and revoked history are restricted to Team Leaders.
                </p>

                <DelegationEventsList
                  events={myActiveDelegation.events}
                  timezone={teamTimezone}
                />
              </div>
            </div>
          </div>
        ) : (
          <EmptyState
            icon="info"
            title="No active Co-Leader delegation"
            description="You do not currently hold an active Workload Redistribution Co-Leader delegation in this team."
          />
        )}
      </div>
    </SectionCard>
  );
}

export default CoLeaderDelegationsSection;
