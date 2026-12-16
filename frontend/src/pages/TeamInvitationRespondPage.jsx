import { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router';
import AuthAlert from '../components/auth/AuthAlert.jsx';
import FormField from '../components/auth/FormField.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import {
  acceptTeamInvitation,
  declineTeamInvitation,
} from '../services/teamService.js';
import {
  extractInvitationTokenFromSearch,
  formatProposedTeamRole,
  resolveInvitationTokenInput,
  submitTeamInvitationAction,
} from '../utils/teamInvitationHelpers.js';
import './TeamInvitationRespondPage.css';

function TeamInvitationRespondPage() {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const { user, refreshSession } = useAuth();

  const urlToken = useMemo(
    () => extractInvitationTokenFromSearch(searchParams.toString()),
    [searchParams],
  );
  const routeEntryKey = `${location.key}:${urlToken}`;

  const [manualEntryState, setManualEntryState] = useState({
    routeKey: '',
    enabled: false,
  });
  const [manualToken, setManualToken] = useState('');
  const [tokenError, setTokenError] = useState('');
  const [activeAction, setActiveAction] = useState(null);
  const [outcome, setOutcome] = useState(null);
  const [errorFeedback, setErrorFeedback] = useState(null);

  const inFlightRef = useRef(false);
  const manualTokenInputRef = useRef(null);
  const switchToManualButtonRef = useRef(null);
  const pendingModeFocusRef = useRef(null);

  const useManualEntry =
    Boolean(urlToken) &&
    manualEntryState.routeKey === routeEntryKey &&
    manualEntryState.enabled;

  const { hasUrlToken, isManualMode, activeToken } = resolveInvitationTokenInput({
    urlToken,
    manualToken,
    useManualEntry,
  });

  useEffect(() => {
    const focusTarget = pendingModeFocusRef.current;
    if (!focusTarget) {
      return;
    }
    pendingModeFocusRef.current = null;

    if (focusTarget === 'manual-input' && isManualMode) {
      manualTokenInputRef.current?.focus();
    } else if (focusTarget === 'switch-to-manual' && !isManualMode) {
      switchToManualButtonRef.current?.focus();
    }
  }, [isManualMode]);

  const handleEnableManualEntry = () => {
    if (inFlightRef.current) {
      return;
    }
    pendingModeFocusRef.current = 'manual-input';
    setTokenError('');
    setErrorFeedback(null);
    setManualEntryState({ routeKey: routeEntryKey, enabled: true });
  };

  const handleUseUrlToken = () => {
    if (inFlightRef.current) {
      return;
    }
    pendingModeFocusRef.current = 'switch-to-manual';
    setTokenError('');
    setErrorFeedback(null);
    setManualEntryState({ routeKey: routeEntryKey, enabled: false });
  };

  const handleAction = async (action) => {
    setTokenError('');
    setErrorFeedback(null);

    const result = await submitTeamInvitationAction({
      action,
      rawToken: activeToken,
      inFlightLock: {
        get current() {
          return inFlightRef.current;
        },
        set current(nextValue) {
          inFlightRef.current = nextValue;
          setActiveAction(nextValue ? action : null);
        },
      },
      acceptFn: acceptTeamInvitation,
      declineFn: declineTeamInvitation,
    });

    if (result.ignoredDuplicate) {
      return;
    }

    if (result.validationError) {
      setTokenError(result.validationError);
      return;
    }

    if (result.ok) {
      setOutcome({
        action,
        invitation: result.data?.invitation || null,
        membership: result.data?.membership || null,
      });
      return;
    }

    setErrorFeedback(result.feedback);
    if (result.feedback?.requiresSessionRefresh) {
      refreshSession();
    }
  };

  const isBusy = activeAction !== null;
  const acceptedTeamId = outcome?.invitation?.teamId;
  const invitationTeamName = outcome?.invitation?.teamName || 'the team';
  const roleLabel = formatProposedTeamRole(
    outcome?.invitation?.proposedRole ??
      outcome?.membership?.teamRole ??
      outcome?.invitation?.proposedTeamRole,
  );

  return (
    <div className="st-invite-respond">
      <div className="st-invite-respond__header">
        <div>
          <h1 className="st-invite-respond__title">Team Invitation Response</h1>
          <p className="st-invite-respond__subtitle">
            Review and respond to a SmartTask team invitation using your
            verified account{user?.email ? ` (${user.email})` : ''}.
          </p>
        </div>
        <Badge variant="blue" dot>
          Invitation Response
        </Badge>
      </div>

      <SectionCard
        title={
          outcome
            ? outcome.action === 'accept'
              ? 'Invitation Accepted'
              : 'Invitation Declined'
            : isManualMode
              ? 'Enter Invitation Token'
              : 'Invitation Link Detected'
        }
        subtitle={
          isManualMode
            ? 'Paste the invitation token from your email if you opened this page without a working link.'
            : 'Accept to join the team workspace or decline if you do not wish to join.'
        }
        action={<Icon name="users" size={18} />}
      >
        <div className="st-invite-respond__body">
          {errorFeedback ? (
            <AuthAlert
              variant={errorFeedback.variant}
              title={errorFeedback.title}
            >
              <p>{errorFeedback.message}</p>
            </AuthAlert>
          ) : null}

          {outcome ? (
            <div className="st-invite-respond__result">
              {outcome.action === 'accept' ? (
                <AuthAlert variant="green" title="Membership Activated">
                  <p>
                    You have joined <strong>{invitationTeamName}</strong> as{' '}
                    <strong>{roleLabel}</strong>.
                  </p>
                </AuthAlert>
              ) : (
                <AuthAlert variant="blue" title="Invitation Declined">
                  <p>
                    You declined the invitation to{' '}
                    <strong>{invitationTeamName}</strong>.
                  </p>
                </AuthAlert>
              )}

              <div className="st-invite-respond__actions">
                {outcome.action === 'accept' && acceptedTeamId ? (
                  <Link
                    to={`/teams/${acceptedTeamId}`}
                    className="st-invite-respond__nav-btn st-invite-respond__nav-btn--primary"
                  >
                    Open Team Workspace
                  </Link>
                ) : null}
                <Link
                  to="/teams"
                  className="st-invite-respond__nav-btn st-invite-respond__nav-btn--secondary"
                >
                  Back to Teams
                </Link>
                <Link
                  to="/tasks"
                  className="st-invite-respond__link"
                >
                  Go to My Tasks
                </Link>
              </div>
            </div>
          ) : (
            <div className="st-invite-respond__form">
              {!isManualMode ? (
                <div className="st-invite-respond__token-stack">
                  <div className="st-invite-respond__token-notice" role="status">
                    <span aria-hidden="true">
                      <Icon name="info" size={16} />
                    </span>
                    <div>
                      An invitation token was loaded securely from your link.
                      Select <strong>Accept Invitation</strong> to join or{' '}
                      <strong>Decline</strong> to reject it.
                    </div>
                  </div>
                  <div className="st-invite-respond__mode-switch">
                    <Button
                      ref={switchToManualButtonRef}
                      variant="secondary"
                      size="sm"
                      disabled={isBusy}
                      onClick={handleEnableManualEntry}
                    >
                      Enter a different token manually
                    </Button>
                  </div>
                </div>
              ) : (
                <div className="st-invite-respond__token-stack">
                  <FormField
                    id="team-invitation-token"
                    label="Invitation Token"
                    required
                    hint="Paste the raw token from your team invitation email. Never share invitation tokens."
                    error={tokenError}
                  >
                    <input
                      ref={manualTokenInputRef}
                      id="team-invitation-token"
                      name="invitationToken"
                      type="text"
                      autoComplete="off"
                      spellCheck={false}
                      className="st-invite-respond__input"
                      value={manualToken}
                      disabled={isBusy}
                      placeholder="Paste invitation token"
                      aria-required="true"
                      aria-invalid={tokenError ? 'true' : undefined}
                      aria-describedby={
                        tokenError
                          ? 'team-invitation-token-error'
                          : 'team-invitation-token-hint'
                      }
                      onChange={(event) => {
                        setManualToken(event.target.value);
                        if (tokenError) {
                          setTokenError('');
                        }
                      }}
                    />
                  </FormField>
                  {hasUrlToken ? (
                    <div className="st-invite-respond__mode-switch">
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={isBusy}
                        onClick={handleUseUrlToken}
                      >
                        Use token from invitation link
                      </Button>
                    </div>
                  ) : null}
                </div>
              )}

              <div className="st-invite-respond__actions">
                <Button
                  variant="primary"
                  disabled={isBusy}
                  aria-busy={activeAction === 'accept'}
                  onClick={() => handleAction('accept')}
                >
                  {activeAction === 'accept'
                    ? 'Accepting Invitation...'
                    : 'Accept Invitation'}
                </Button>
                <Button
                  variant="secondary"
                  disabled={isBusy}
                  aria-busy={activeAction === 'decline'}
                  onClick={() => handleAction('decline')}
                >
                  {activeAction === 'decline'
                    ? 'Declining Invitation...'
                    : 'Decline Invitation'}
                </Button>
                <Link
                  to="/teams"
                  className="st-invite-respond__link"
                >
                  Back to Teams
                </Link>
              </div>
            </div>
          )}
        </div>
      </SectionCard>
    </div>
  );
}

export default TeamInvitationRespondPage;
