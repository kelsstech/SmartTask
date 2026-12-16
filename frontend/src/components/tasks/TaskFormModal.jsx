import { useMemo, useState } from 'react';
import {
  ILLUSTRATIVE_ASSIGNEE_POOL,
  ILLUSTRATIVE_PROJECT_CATALOG,
} from '../../utils/illustrativeTasksData.js';
import { validateRequesterReason } from '../../utils/projectPermissions.js';
import {
  getEligibleAssigneesForScope,
  getTaskCreationScopes,
} from '../../utils/taskPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import Icon from '../Icon.jsx';
import Modal from '../Modal.jsx';
import './TaskFormModal.css';

const TASK_DESCRIPTION_MAX = 500;

function TaskFormModal({
  isOpen,
  currentRole,
  defaultScopeKey = 'solo',
  lockedScopeKey = null,
  projectCatalog = ILLUSTRATIVE_PROJECT_CATALOG,
  assigneePool = ILLUSTRATIVE_ASSIGNEE_POOL,
  isSubmitting = false,
  submitError = '',
  onScopeChange,
  onClose,
  onCreateTaskOrRequest,
}) {
  const scopeOptions = useMemo(
    () => getTaskCreationScopes(currentRole, projectCatalog),
    [currentRole, projectCatalog],
  );

  const lockedScope = useMemo(() => {
    if (!lockedScopeKey) return null;
    return scopeOptions.find((scope) => scope.key === lockedScopeKey) || null;
  }, [scopeOptions, lockedScopeKey]);

  const isScopeLocked = Boolean(lockedScopeKey);

  const resolvedInitialScopeKey = useMemo(() => {
    if (lockedScopeKey) {
      return lockedScope ? lockedScope.key : '';
    }
    const exists = scopeOptions.some((scope) => scope.key === defaultScopeKey);
    return exists ? defaultScopeKey : scopeOptions[0]?.key || 'solo';
  }, [scopeOptions, defaultScopeKey, lockedScopeKey, lockedScope]);

  const [scopeKey, setScopeKey] = useState(resolvedInitialScopeKey);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [requesterReason, setRequesterReason] = useState('');
  const [priority, setPriority] = useState('medium');
  const [dueDate, setDueDate] = useState('');
  const [assigneeId, setAssigneeId] = useState('');
  const [errors, setErrors] = useState({});

  const selectedScope = useMemo(() => {
    if (isScopeLocked) return lockedScope;
    return (
      scopeOptions.find((scope) => scope.key === scopeKey) || scopeOptions[0]
    );
  }, [isScopeLocked, lockedScope, scopeOptions, scopeKey]);

  const eligibleAssignees = useMemo(
    () => getEligibleAssigneesForScope(selectedScope, assigneePool),
    [selectedScope, assigneePool],
  );

  const isRequestMode = selectedScope?.mode === 'request';
  const showAssigneeField =
    selectedScope?.mode === 'direct' && selectedScope?.scopeType !== 'solo';
  const hasZeroEligibleAssignees =
    showAssigneeField && eligibleAssignees.length === 0;

  const targetSummary = useMemo(() => {
    if (!selectedScope) {
      return isScopeLocked
        ? 'Target: Unavailable or Unauthorized Project Scope'
        : 'Target: Unavailable Scope';
    }
    if (selectedScope.scopeType === 'solo') {
      return 'Target: Private Solo Workspace';
    }
    if (selectedScope.scopeType === 'project') {
      return `Target: Project — ${selectedScope.projectName || selectedScope.scopeLabel}`;
    }
    return `Target: Team — ${selectedScope.teamName || selectedScope.scopeLabel}`;
  }, [selectedScope, isScopeLocked]);

  const resolvedAssigneeId = useMemo(() => {
    if (!showAssigneeField) return '';
    const stillValid = eligibleAssignees.some(
      (member) => member.userId === assigneeId,
    );
    if (stillValid) return assigneeId;
    return eligibleAssignees[0]?.userId || '';
  }, [showAssigneeField, eligibleAssignees, assigneeId]);

  const validate = () => {
    const nextErrors = {};
    const trimmedTitle = title.trim();
    const trimmedDescription = description.trim();

    if (!selectedScope) {
      nextErrors.scope = isScopeLocked
        ? 'Locked project scope is missing, archived, or unauthorized for task creation.'
        : 'Selected project scope is unavailable or archived for task creation.';
    }

    if (!trimmedTitle) {
      nextErrors.title = 'Task title is required.';
    } else if (trimmedTitle.length < 3) {
      nextErrors.title = 'Task title must be at least 3 characters.';
    } else if (trimmedTitle.length > 120) {
      nextErrors.title = 'Task title must be 120 characters or fewer.';
    }

    if (trimmedDescription.length > TASK_DESCRIPTION_MAX) {
      nextErrors.description =
        'Task description must be 500 characters or fewer.';
    }

    if (isRequestMode) {
      const reasonResult = validateRequesterReason(requesterReason);
      if (!reasonResult.ok) {
        nextErrors.requesterReason = reasonResult.error;
      }
    }

    if (showAssigneeField) {
      if (eligibleAssignees.length === 0) {
        nextErrors.assigneeId =
          'Add at least one active member to this project before creating an official project task.';
      } else if (
        !resolvedAssigneeId ||
        !eligibleAssignees.some((member) => member.userId === resolvedAssigneeId)
      ) {
        nextErrors.assigneeId =
          'Select an eligible assignee for this official task.';
      }
    }

    return nextErrors;
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    const nextErrors = validate();
    setErrors(nextErrors);

    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const chosenAssignee = eligibleAssignees.find(
      (member) => member.userId === resolvedAssigneeId,
    );

    onCreateTaskOrRequest({
      scope: selectedScope,
      title: title.trim(),
      description: description.trim(),
      priority,
      dueDate: dueDate || null,
      assignee: chosenAssignee || null,
      requesterReason: isRequestMode ? requesterReason.trim() : undefined,
    });
  };

  const modalTitle = isRequestMode
    ? 'Submit Task Creation Request'
    : selectedScope?.scopeType === 'solo'
      ? 'Create Personal Solo Task'
      : 'Create Official Team / Project Task';

  const modalDescription = isRequestMode
    ? 'Your request will remain pending in Requests & Approvals until reviewed by an authorized approver.'
    : selectedScope?.scopeType === 'solo'
      ? 'Creates an active personal task saved directly to your Solo Workspace.'
      : 'Creates an active task in local UI preview state.';

  return (
    <Modal
      isOpen={isOpen}
      title={modalTitle}
      description={modalDescription}
      size="md"
      onClose={onClose}
      footer={
        <>
          <span className="st-task-form__preview-note">
            {selectedScope?.scopeType === 'solo'
              ? 'Saved to your Solo Workspace account.'
              : 'Local preview only — not saved to MySQL.'}
          </span>
          <Button
            variant="secondary"
            size="md"
            disabled={isSubmitting}
            onClick={onClose}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="st-task-form"
            variant="primary"
            size="md"
            disabled={!selectedScope || hasZeroEligibleAssignees || isSubmitting}
          >
            {isSubmitting
              ? isRequestMode
                ? 'Submitting...'
                : 'Creating...'
              : isRequestMode
                ? 'Submit Request'
                : 'Create Task'}
          </Button>
        </>
      }
    >
      <form
        id="st-task-form"
        className="st-task-form"
        onSubmit={handleSubmit}
        noValidate
      >
        {submitError ? (
          <div
            className="st-task-form__mode-banner st-task-form__mode-banner--request"
            role="alert"
          >
            <span className="st-task-form__mode-icon" aria-hidden="true">
              <Icon name="risk" size={15} />
            </span>
            <span>{submitError}</span>
          </div>
        ) : null}
        <div
          className={`st-task-form__mode-banner ${
            !selectedScope || isRequestMode
              ? 'st-task-form__mode-banner--request'
              : 'st-task-form__mode-banner--direct'
          }`}
          role="status"
        >
          <span className="st-task-form__mode-icon" aria-hidden="true">
            <Icon
              name={!selectedScope ? 'risk' : isRequestMode ? 'shield' : 'info'}
              size={15}
            />
          </span>
          <div>
            {!selectedScope ? (
              <>
                <strong>{targetSummary}:</strong> The requested project scope is
                missing, archived, or unauthorized. Task submission is blocked
                and will not fall back to another scope.
              </>
            ) : isRequestMode ? (
              <>
                <strong>
                  Request Mode ({currentRole.label}) — {targetSummary}:
                </strong>{' '}
                Submitting creates a pending request (`Pending Review`). It will
                not appear as an official team or project task until approved.
                {currentRole.id === 'project_leader'
                  ? ' Project Leaders cannot directly create official project tasks in v1.0.'
                  : ''}
              </>
            ) : selectedScope.scopeType === 'solo' ? (
              <>
                <strong>{targetSummary}:</strong> Personal tasks are created
                directly with full user control and require no approval.
              </>
            ) : (
              <>
                <strong>
                  Direct Creation ({currentRole.label}) — {targetSummary}:
                </strong>{' '}
                {selectedScope.scopeType === 'project'
                  ? 'Creates an official project task assigned to an active member of this project.'
                  : 'Creates an official team-wide task assigned to an active member of the parent team.'}
              </>
            )}
          </div>
        </div>

        <div className="st-task-form__field">
          <label htmlFor="task-form-scope" className="st-task-form__label">
            Workspace / Team / Project Scope
            <span className="st-task-form__required" aria-hidden="true">
              *
            </span>
          </label>
          <select
            id="task-form-scope"
            className={`st-task-form__select ${
              errors.scope ? 'st-task-form__select--error' : ''
            }`}
            value={selectedScope?.key || ''}
            disabled={isScopeLocked}
            aria-invalid={errors.scope ? 'true' : 'false'}
            aria-describedby={errors.scope ? 'task-form-scope-error' : undefined}
            onChange={(event) => {
              const nextKey = event.target.value;
              setScopeKey(nextKey);
              setAssigneeId('');
              setErrors((prev) => ({
                ...prev,
                scope: undefined,
                assigneeId: undefined,
                requesterReason: undefined,
              }));
              onScopeChange?.(nextKey);
            }}
          >
            {selectedScope ? (
              scopeOptions.map((scope) => (
                <option key={scope.key} value={scope.key}>
                  {scope.label}
                </option>
              ))
            ) : (
              <option value="">Project scope unavailable or unauthorized</option>
            )}
          </select>
          {errors.scope ? (
            <span
              id="task-form-scope-error"
              className="st-task-form__error"
              role="alert"
            >
              {errors.scope}
            </span>
          ) : null}
          <div className="st-task-form__hint">
            <strong>{targetSummary}</strong>
            {selectedScope?.scopeType === 'solo' ? (
              <>
                {' '}
                · <Badge variant="blue">Saved to Account</Badge>
              </>
            ) : (
              <>
                {' '}
                · Active Persona: {currentRole.displayName} ({currentRole.label}) ·{' '}
                <Badge variant={isRequestMode ? 'amber' : 'blue'}>
                  {isRequestMode ? 'Approval Required' : 'Direct Creation'}
                </Badge>
                {isScopeLocked && selectedScope
                  ? ` · Locked to project (${selectedScope.projectName})`
                  : isScopeLocked
                    ? ' · Locked project unavailable'
                    : ''}
              </>
            )}
          </div>
        </div>

        <div className="st-task-form__field">
          <label htmlFor="task-form-title" className="st-task-form__label">
            Task Title
            <span className="st-task-form__required" aria-hidden="true">
              *
            </span>
          </label>
          <input
            id="task-form-title"
            type="text"
            className={`st-task-form__input ${
              errors.title ? 'st-task-form__input--error' : ''
            }`}
            value={title}
            onChange={(event) => {
              setTitle(event.target.value);
              if (errors.title) {
                setErrors((prev) => ({ ...prev, title: undefined }));
              }
            }}
            placeholder={
              isRequestMode
                ? 'e.g., Add integration tests for project authorization'
                : 'e.g., Review sprint deliverables checklist'
            }
            maxLength={120}
            aria-invalid={errors.title ? 'true' : 'false'}
            aria-describedby={errors.title ? 'task-form-title-error' : undefined}
          />
          {errors.title ? (
            <span
              id="task-form-title-error"
              className="st-task-form__error"
              role="alert"
            >
              {errors.title}
            </span>
          ) : null}
        </div>

        <div className="st-task-form__field">
          <label
            htmlFor="task-form-description"
            className="st-task-form__label"
          >
            Description
          </label>
          <textarea
            id="task-form-description"
            className={`st-task-form__textarea ${
              errors.description ? 'st-task-form__input--error' : ''
            }`}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              if (errors.description) {
                setErrors((prev) => ({ ...prev, description: undefined }));
              }
            }}
            placeholder="Optional notes, acceptance criteria, or checklist details (up to 500 trimmed characters)..."
            aria-invalid={errors.description ? 'true' : 'false'}
            aria-describedby={
              errors.description
                ? 'task-form-description-error'
                : 'task-form-description-hint'
            }
          />
          {errors.description ? (
            <span
              id="task-form-description-error"
              className="st-task-form__error"
              role="alert"
            >
              {errors.description}
            </span>
          ) : (
            <span
              id="task-form-description-hint"
              className="st-task-form__hint tabular-nums"
            >
              {description.trim().length} / {TASK_DESCRIPTION_MAX} characters
              (trimmed)
            </span>
          )}
        </div>

        {isRequestMode ? (
          <div className="st-task-form__field">
            <label
              htmlFor="task-form-requester-reason"
              className="st-task-form__label"
            >
              Request Reason
              <span className="st-task-form__required" aria-hidden="true">
                *
              </span>
            </label>
            <textarea
              id="task-form-requester-reason"
              className={`st-task-form__textarea ${
                errors.requesterReason ? 'st-task-form__input--error' : ''
              }`}
              value={requesterReason}
              onChange={(event) => {
                setRequesterReason(event.target.value);
                if (errors.requesterReason) {
                  setErrors((prev) => ({
                    ...prev,
                    requesterReason: undefined,
                  }));
                }
              }}
              placeholder="Explain why this task creation request is needed (1–1,000 characters)..."
              maxLength={1000}
              aria-invalid={errors.requesterReason ? 'true' : 'false'}
              aria-describedby={
                errors.requesterReason
                  ? 'task-form-requester-reason-error'
                  : undefined
              }
            />
            {errors.requesterReason ? (
              <span
                id="task-form-requester-reason-error"
                className="st-task-form__error"
                role="alert"
              >
                {errors.requesterReason}
              </span>
            ) : null}
          </div>
        ) : null}

        <div className="st-task-form__grid-2">
          <div className="st-task-form__field">
            <label htmlFor="task-form-priority" className="st-task-form__label">
              {isRequestMode ? 'Proposed Task Priority' : 'Task Priority'}
            </label>
            <select
              id="task-form-priority"
              className="st-task-form__select"
              value={priority}
              onChange={(event) => setPriority(event.target.value)}
              aria-describedby="task-form-priority-hint"
            >
              <option value="low">Low</option>
              <option value="medium">Medium</option>
              <option value="high">High</option>
            </select>
            <span id="task-form-priority-hint" className="st-task-form__hint">
              Indicates how important this task is.
            </span>
          </div>

          <div className="st-task-form__field">
            <label htmlFor="task-form-due-date" className="st-task-form__label">
              {isRequestMode ? 'Proposed Due Date' : 'Due Date'}
            </label>
            <input
              id="task-form-due-date"
              type="date"
              className="st-task-form__input"
              value={dueDate}
              onChange={(event) => setDueDate(event.target.value)}
              aria-describedby="task-form-due-date-hint"
            />
            <span id="task-form-due-date-hint" className="st-task-form__hint">
              {selectedScope?.scopeType === 'solo'
                ? 'Optional target completion date.'
                : 'Optional — recommended for team and project planning.'}
            </span>
          </div>
        </div>

        {showAssigneeField ? (
          <div className="st-task-form__field">
            <label htmlFor="task-form-assignee" className="st-task-form__label">
              Assignee
              <span className="st-task-form__required" aria-hidden="true">
                *
              </span>
            </label>
            {hasZeroEligibleAssignees ? (
              <div
                className="st-task-form__mode-banner st-task-form__mode-banner--request"
                role="alert"
              >
                <span className="st-task-form__mode-icon" aria-hidden="true">
                  <Icon name="risk" size={15} />
                </span>
                <span>
                  This project currently has no eligible active members. Add at
                  least one active parent-team member to the project before
                  creating an official project task.
                </span>
              </div>
            ) : (
              <select
                id="task-form-assignee"
                className={`st-task-form__select ${
                  errors.assigneeId ? 'st-task-form__select--error' : ''
                }`}
                value={resolvedAssigneeId}
                onChange={(event) => {
                  setAssigneeId(event.target.value);
                  if (errors.assigneeId) {
                    setErrors((prev) => ({ ...prev, assigneeId: undefined }));
                  }
                }}
                aria-invalid={errors.assigneeId ? 'true' : 'false'}
                aria-describedby={
                  errors.assigneeId ? 'task-form-assignee-error' : undefined
                }
              >
                {eligibleAssignees.map((member) => (
                  <option key={member.userId} value={member.userId}>
                    {member.name} ({member.roleLabel})
                  </option>
                ))}
              </select>
            )}
            {errors.assigneeId ? (
              <span
                id="task-form-assignee-error"
                className="st-task-form__error"
                role="alert"
              >
                {errors.assigneeId}
              </span>
            ) : null}
          </div>
        ) : null}
      </form>
    </Modal>
  );
}

export default TaskFormModal;
