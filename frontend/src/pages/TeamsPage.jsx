import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router';
import AuthAlert from '../components/auth/AuthAlert.jsx';
import FormField from '../components/auth/FormField.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import EmptyState from '../components/EmptyState.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import {
  createTeam,
  listPendingInvitations,
  listTeams,
} from '../services/teamService.js';
import { getTeamRoleSummary } from '../utils/teamPermissions.js';
import {
  formatInvitationProposedRole,
  formatTeamTimestamp,
  loadTeamsOverview,
  resolvePendingInvitationPresentation,
  submitCreateTeam,
  validateCreateTeamForm,
} from '../utils/teamsPageHelpers.js';
import './TeamsPage.css';

function TeamsPage() {
  const { user, refreshSession } = useAuth();
  const defaultTimezone = user?.timezone || 'UTC';

  const [teams, setTeams] = useState([]);
  const [invitations, setInvitations] = useState([]);
  const [loadStatus, setLoadStatus] = useState('loading');
  const [teamsError, setTeamsError] = useState(null);
  const [invitationsError, setInvitationsError] = useState(null);

  const [name, setName] = useState('');
  const [slug, setSlug] = useState('');
  const [timezone, setTimezone] = useState(defaultTimezone);
  const [hasEditedTimezone, setHasEditedTimezone] = useState(false);
  const [hasSubmittedForm, setHasSubmittedForm] = useState(false);
  const [formErrors, setFormErrors] = useState({});
  const [formErrorBanner, setFormErrorBanner] = useState(null);
  const [createdTeamNotice, setCreatedTeamNotice] = useState(null);
  const [isCreating, setIsCreating] = useState(false);

  const createInFlightRef = useRef(false);
  const isMountedRef = useRef(true);
  const overviewRequestIdRef = useRef(0);
  const loadStatusRef = useRef('loading');
  const effectiveTimezone = hasEditedTimezone ? timezone : defaultTimezone;

  useEffect(() => {
    loadStatusRef.current = loadStatus;
  }, [loadStatus]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      overviewRequestIdRef.current += 1;
    };
  }, []);

  const applyOverviewResult = useCallback(
    (overview, requestId) => {
      if (!isMountedRef.current || overviewRequestIdRef.current !== requestId) {
        return;
      }

      setTeams(overview.teams);
      setInvitations(overview.invitations);
      setTeamsError(overview.teamsError);
      setInvitationsError(overview.invitationsError);
      setLoadStatus(overview.teamsOk ? 'ready' : 'error');

      if (
        overview.teamsError?.status === 401 ||
        overview.invitationsError?.status === 401
      ) {
        refreshSession();
      }
    },
    [refreshSession],
  );

  const fetchOverview = useCallback(async () => {
    const requestId = overviewRequestIdRef.current + 1;
    overviewRequestIdRef.current = requestId;

    setLoadStatus('loading');
    setTeamsError(null);
    setInvitationsError(null);

    const overview = await loadTeamsOverview({
      listTeamsFn: listTeams,
      listPendingInvitationsFn: listPendingInvitations,
    });

    applyOverviewResult(overview, requestId);
  }, [applyOverviewResult]);

  useEffect(() => {
    let ignore = false;
    const requestId = overviewRequestIdRef.current + 1;
    overviewRequestIdRef.current = requestId;

    loadTeamsOverview({
      listTeamsFn: listTeams,
      listPendingInvitationsFn: listPendingInvitations,
    }).then((overview) => {
      if (ignore) return;
      applyOverviewResult(overview, requestId);
    });

    return () => {
      ignore = true;
      overviewRequestIdRef.current += 1;
    };
  }, [applyOverviewResult]);

  const revalidateIfSubmitted = (nextValues) => {
    if (!hasSubmittedForm) {
      return;
    }
    setFormErrors(validateCreateTeamForm(nextValues));
  };

  const handleCreateSubmit = async (event) => {
    event.preventDefault();
    setHasSubmittedForm(true);
    setFormErrorBanner(null);
    setCreatedTeamNotice(null);

    let didInvalidateOverview = false;

    const result = await submitCreateTeam({
      formValues: { name, slug, timezone: effectiveTimezone },
      inFlightLock: {
        get current() {
          return createInFlightRef.current;
        },
        set current(nextVal) {
          createInFlightRef.current = nextVal;
          if (nextVal) {
            overviewRequestIdRef.current += 1;
            didInvalidateOverview = true;
          }
          if (isMountedRef.current) {
            setIsCreating(nextVal);
          }
        },
      },
      createTeamFn: createTeam,
      listTeamsFn: listTeams,
    });

    if (result.ignoredDuplicate || !isMountedRef.current) {
      return;
    }

    if (!result.ok) {
      setFormErrors(result.fieldErrors || {});
      if (result.error) {
        setFormErrorBanner(result.error);
        if (result.error.status === 401) {
          refreshSession();
        }
      }
      if (didInvalidateOverview && loadStatusRef.current === 'loading') {
        fetchOverview();
      }
      return;
    }

    overviewRequestIdRef.current += 1;
    setFormErrors({});
    setHasSubmittedForm(false);
    setName('');
    setSlug('');
    setTimezone(defaultTimezone);
    setHasEditedTimezone(false);
    setCreatedTeamNotice(result.createdTeam);

    if (Array.isArray(result.refreshedTeams)) {
      setTeams(result.refreshedTeams);
      setLoadStatus('ready');
      setTeamsError(null);
    } else if (result.createdTeam) {
      setTeams((prev) => [
        result.createdTeam,
        ...prev.filter((item) => item.id !== result.createdTeam.id),
      ]);
      setLoadStatus('ready');
      setTeamsError(null);
    }
  };

  return (
    <div className="st-teams">
      <div className="st-teams__header">
        <div>
          <h1 className="st-teams__title">Teams</h1>
          <p className="st-teams__subtitle">
            Manage isolated collaborative teams, review your Team Owner and Team
            Leader roles, and track pending invitations.
          </p>
        </div>
        <div className="st-teams__header-actions">
          <Button
            variant="secondary"
            size="sm"
            disabled={loadStatus === 'loading'}
            onClick={fetchOverview}
          >
            {loadStatus === 'loading' ? 'Refreshing...' : 'Refresh'}
          </Button>
        </div>
      </div>

      <div className="st-teams__grid">
        <div className="st-teams__primary">
          <SectionCard
            title="Your Teams"
            subtitle="Active teams where you hold an active team membership"
            action={
              <Badge variant="blue">
                {loadStatus === 'loading'
                  ? 'Loading'
                  : `${teams.length} ${teams.length === 1 ? 'Team' : 'Teams'}`}
              </Badge>
            }
          >
            {loadStatus === 'loading' ? (
              <div className="st-teams__status" role="status" aria-live="polite">
                Loading your teams...
              </div>
            ) : teamsError ? (
              <div className="st-teams__error-block">
                <AuthAlert
                  variant={teamsError.unavailable ? 'blue' : 'red'}
                  title="Unable to Load Teams"
                >
                  <p>{teamsError.message}</p>
                </AuthAlert>
                <div>
                  <Button variant="secondary" size="sm" onClick={fetchOverview}>
                    Retry Loading Teams
                  </Button>
                </div>
              </div>
            ) : teams.length === 0 ? (
              <EmptyState
                icon="users"
                title="No teams yet"
                description="Create a new team using the form or open an invitation link from your email to join an existing team."
              />
            ) : (
              <ul className="st-teams__list">
                {teams.map((team) => {
                  const roleSummary = getTeamRoleSummary(team, user?.id);
                  const joinedLabel = formatTeamTimestamp(
                    team.membership?.joinedAt,
                  );

                  return (
                    <li key={team.id} className="st-team-card">
                      <div className="st-team-card__main">
                        <div className="st-team-card__top">
                          <Link
                            to={`/teams/${team.id}`}
                            className="st-team-card__name"
                          >
                            {team.name}
                          </Link>
                          <div className="st-team-card__badges">
                            {roleSummary.badges.map((badge) => (
                              <Badge key={badge.key} variant={badge.variant}>
                                {badge.label}
                              </Badge>
                            ))}
                            {team.membership?.status === 'active' ? (
                              <Badge variant="green" dot>
                                Active
                              </Badge>
                            ) : null}
                          </div>
                        </div>

                        <div className="st-team-card__meta">
                          {team.slug ? (
                            <span className="st-team-card__slug">
                              {team.slug}
                            </span>
                          ) : null}
                          {team.timezone ? <span>{team.timezone}</span> : null}
                          {joinedLabel ? (
                            <span>Joined {joinedLabel}</span>
                          ) : null}
                        </div>

                        {roleSummary.isOwner && !roleSummary.isTeamLeader ? (
                          <p className="st-team-card__role-note">
                            Team Owner governance active (Team Member role;
                            appoint an initial Team Leader inside the team when
                            ready).
                          </p>
                        ) : null}
                      </div>

                      <div className="st-team-card__actions">
                        <Link
                          to={`/teams/${team.id}`}
                          className="st-team-card__link"
                        >
                          Open Team
                        </Link>
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          <SectionCard
            title="Pending Team Invitations"
            subtitle="Active unexpired invitations addressed to your verified email"
            action={
              <Badge variant={invitations.length > 0 ? 'amber' : 'neutral'}>
                {invitations.length} Pending
              </Badge>
            }
          >
            {loadStatus === 'loading' ? (
              <div className="st-teams__status" role="status">
                Checking pending invitations...
              </div>
            ) : invitationsError ? (
              <div className="st-teams__error-block">
                <AuthAlert
                  variant={invitationsError.unavailable ? 'blue' : 'amber'}
                  title="Pending Invitations Notice"
                >
                  <p>{invitationsError.message}</p>
                </AuthAlert>
                <div>
                  <Button variant="secondary" size="sm" onClick={fetchOverview}>
                    Retry
                  </Button>
                </div>
              </div>
            ) : invitations.length === 0 ? (
              <EmptyState
                icon="info"
                title="No pending invitations"
                description="You have no pending team invitations at the moment."
              />
            ) : (
              <ul className="st-teams__list">
                {invitations.map((invitation) => {
                  const expiresLabel = formatTeamTimestamp(invitation.expiresAt);
                  const presentation =
                    resolvePendingInvitationPresentation(invitation);

                  return (
                    <li key={invitation.id} className="st-invite-item">
                      <div className="st-invite-item__top">
                        <div>
                          <div className="st-invite-item__team">
                            {invitation.teamName || `Team #${invitation.teamId}`}
                          </div>
                          <div className="st-invite-item__meta">
                            <span>
                              Proposed role:{' '}
                              <strong>
                                {formatInvitationProposedRole(
                                  invitation.proposedRole,
                                )}
                              </strong>
                            </span>
                            {expiresLabel ? (
                              <span>Expires {expiresLabel}</span>
                            ) : null}
                          </div>
                        </div>
                        <Badge variant="amber" dot>
                          {invitation.status || 'pending'}
                        </Badge>
                      </div>

                      <div className="st-invite-item__foot">
                        <p className="st-invite-item__guidance">
                          {presentation.instruction}
                        </p>
                        {presentation.hasAuthorizedToken &&
                        presentation.respondPath ? (
                          <Link
                            to={presentation.respondPath}
                            className="st-team-card__link"
                          >
                            Respond to Invitation
                          </Link>
                        ) : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>
        </div>

        <div className="st-teams__secondary">
          <SectionCard
            title="Create Team"
            subtitle="Start a new collaborative team as Team Owner"
            action={<Icon name="users" size={18} />}
          >
            <form
              className="st-teams__form"
              onSubmit={handleCreateSubmit}
              noValidate
            >
              {createdTeamNotice ? (
                <AuthAlert variant="green" title="Team Created">
                  <p>
                    <strong>{createdTeamNotice.name}</strong> is ready. You are
                    the <strong>Team Owner</strong> and begin with the{' '}
                    <strong>Team Member</strong> role until an initial Team
                    Leader is appointed.
                  </p>
                  <p className="st-teams__alert-link-wrap">
                    <Link
                      to={`/teams/${createdTeamNotice.id}`}
                      className="st-teams__alert-link"
                    >
                      Open {createdTeamNotice.name}
                    </Link>
                  </p>
                </AuthAlert>
              ) : null}

              {formErrorBanner ? (
                <AuthAlert
                  variant={formErrorBanner.unavailable ? 'blue' : 'red'}
                  title="Could Not Create Team"
                >
                  <p>{formErrorBanner.message}</p>
                </AuthAlert>
              ) : null}

              <FormField
                id="create-team-name"
                label="Team Name"
                required
                hint="2–150 characters."
                error={formErrors.name}
              >
                <input
                  id="create-team-name"
                  name="name"
                  type="text"
                  maxLength={150}
                  className="st-teams__input"
                  value={name}
                  disabled={isCreating}
                  placeholder="e.g., Platform Engineering"
                  aria-required="true"
                  aria-invalid={Boolean(formErrors.name)}
                  aria-describedby={
                    formErrors.name
                      ? 'create-team-name-error'
                      : 'create-team-name-hint'
                  }
                  onChange={(event) => {
                    const nextName = event.target.value;
                    setName(nextName);
                    revalidateIfSubmitted({
                      name: nextName,
                      slug,
                      timezone: effectiveTimezone,
                    });
                  }}
                />
              </FormField>

              <FormField
                id="create-team-slug"
                label="Custom Slug (Optional)"
                hint="Lowercase letters, numbers, and single hyphens. Leave blank to auto-generate."
                error={formErrors.slug}
              >
                <input
                  id="create-team-slug"
                  name="slug"
                  type="text"
                  maxLength={160}
                  className="st-teams__input st-teams__input--mono"
                  value={slug}
                  disabled={isCreating}
                  placeholder="platform-engineering"
                  aria-invalid={Boolean(formErrors.slug)}
                  aria-describedby={
                    formErrors.slug
                      ? 'create-team-slug-error'
                      : 'create-team-slug-hint'
                  }
                  onChange={(event) => {
                    const nextSlug = event.target.value;
                    setSlug(nextSlug);
                    revalidateIfSubmitted({
                      name,
                      slug: nextSlug,
                      timezone: effectiveTimezone,
                    });
                  }}
                />
              </FormField>

              <FormField
                id="create-team-timezone"
                label="Team Timezone (Optional)"
                hint="Defaults to your account timezone when omitted."
                error={formErrors.timezone}
              >
                <input
                  id="create-team-timezone"
                  name="timezone"
                  type="text"
                  maxLength={64}
                  className="st-teams__input st-teams__input--mono"
                  value={effectiveTimezone}
                  disabled={isCreating}
                  placeholder="UTC"
                  aria-invalid={Boolean(formErrors.timezone)}
                  aria-describedby={
                    formErrors.timezone
                      ? 'create-team-timezone-error'
                      : 'create-team-timezone-hint'
                  }
                  onChange={(event) => {
                    const nextTimezone = event.target.value;
                    setHasEditedTimezone(true);
                    setTimezone(nextTimezone);
                    revalidateIfSubmitted({
                      name,
                      slug,
                      timezone: nextTimezone,
                    });
                  }}
                />
              </FormField>

              <div className="st-teams__form-note">
                Creating a team makes you its <strong>Team Owner</strong>. Team
                Owner and Team Leader remain separate roles.
              </div>

              <Button
                type="submit"
                variant="primary"
                disabled={isCreating}
                aria-busy={isCreating}
              >
                {isCreating ? 'Creating Team...' : 'Create Team'}
              </Button>
            </form>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}

export default TeamsPage;
