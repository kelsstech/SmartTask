import { useState } from 'react';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import Icon from '../Icon.jsx';
import Modal from '../Modal.jsx';
import './ProjectFormModal.css';

const PROJECT_NAME_MIN = 1;
const PROJECT_NAME_MAX = 160;
const PROJECT_DESCRIPTION_MAX = 10000;
const IANA_TIMEZONE_MAX = 64;

const COMMON_TIMEZONE_SUGGESTIONS = [
  'Asia/Manila',
  'UTC',
  'Asia/Singapore',
  'Asia/Tokyo',
  'America/New_York',
  'Europe/London',
];

function validateProjectTimezoneInput(rawValue) {
  const trimmed = String(rawValue ?? '').trim();
  if (!trimmed) {
    return { ok: true, value: null, error: null };
  }
  if (trimmed.length > IANA_TIMEZONE_MAX) {
    return {
      ok: false,
      value: trimmed,
      error: `Project timezone must be ${IANA_TIMEZONE_MAX} characters or fewer.`,
    };
  }
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: trimmed });
    return { ok: true, value: trimmed, error: null };
  } catch {
    return {
      ok: false,
      value: trimmed,
      error:
        'Project timezone must be a valid IANA timezone identifier (e.g., Asia/Manila, UTC).',
    };
  }
}

function ProjectFormModal({
  isOpen,
  mode = 'create',
  project = null,
  parentTeam = null,
  isSubmitting = false,
  submitError = null,
  onClearSubmitError,
  onClose,
  onSubmitProject,
}) {
  const isEditMode = mode === 'edit' && Boolean(project);
  const resolvedTeamId = project?.teamId || parentTeam?.id || null;
  const resolvedTeamName =
    project?.teamName || parentTeam?.name || 'Selected Team';
  const resolvedTeamTimezone = parentTeam?.timezone || 'UTC';

  const [name, setName] = useState(isEditMode ? project.name || '' : '');
  const [description, setDescription] = useState(
    isEditMode ? project.description || '' : '',
  );
  const [timezone, setTimezone] = useState(
    isEditMode ? project.timezone || '' : '',
  );
  const [errors, setErrors] = useState({});
  const [localError, setLocalError] = useState('');

  const clearServerErrors = () => {
    if (localError) {
      setLocalError('');
    }
    if (submitError && typeof onClearSubmitError === 'function') {
      onClearSubmitError();
    }
  };

  const validate = () => {
    const nextErrors = {};
    const trimmedName = name.trim();
    const trimmedDescription = description.trim();

    if (!trimmedName) {
      nextErrors.name = 'Project name is required.';
    } else if (
      trimmedName.length < PROJECT_NAME_MIN ||
      trimmedName.length > PROJECT_NAME_MAX
    ) {
      nextErrors.name = `Project name must be between ${PROJECT_NAME_MIN} and ${PROJECT_NAME_MAX} characters.`;
    }

    if (trimmedDescription.length > PROJECT_DESCRIPTION_MAX) {
      nextErrors.description = `Project description must be ${PROJECT_DESCRIPTION_MAX} characters or fewer.`;
    }

    const tzCheck = validateProjectTimezoneInput(timezone);
    if (!tzCheck.ok) {
      nextErrors.timezone = tzCheck.error;
    }

    return {
      nextErrors,
      trimmedName,
      descriptionValue: trimmedDescription === '' ? null : trimmedDescription,
      tzValue: tzCheck.value,
    };
  };

  const handleClose = () => {
    if (isSubmitting) {
      return;
    }
    onClose();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    if (isSubmitting) {
      return;
    }
    setLocalError('');

    const { nextErrors, trimmedName, descriptionValue, tzValue } = validate();
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const result = await onSubmitProject({
      mode: isEditMode ? 'edit' : 'create',
      projectId: project?.id || null,
      teamId: resolvedTeamId,
      name: trimmedName,
      description: descriptionValue,
      timezone: tzValue,
    });

    if (result && !result.ok && !result.ignored && !submitError && result.error) {
      setLocalError(
        typeof result.error === 'string'
          ? result.error
          : result.error.message || 'Unable to save project right now.',
      );
    }
  };

  const displayedError =
    typeof submitError === 'string'
      ? submitError
      : submitError?.message || localError;
  const displayedErrorCode =
    submitError && typeof submitError === 'object' ? submitError.code : null;

  return (
    <Modal
      isOpen={isOpen}
      title={isEditMode ? `Edit Project — ${project.name}` : 'Create Project'}
      description={
        isEditMode
          ? 'Update official project definition details.'
          : 'Create an active project under your selected team.'
      }
      size="md"
      closeOnBackdrop={!isSubmitting}
      onClose={handleClose}
      footer={
        <>
          <Button
            variant="secondary"
            size="md"
            onClick={handleClose}
            disabled={isSubmitting}
          >
            Cancel
          </Button>
          <Button
            type="submit"
            form="st-project-form"
            variant="primary"
            size="md"
            disabled={isSubmitting}
          >
            {isSubmitting
              ? isEditMode
                ? 'Saving Changes...'
                : 'Creating Project...'
              : isEditMode
                ? 'Save Changes'
                : 'Create Project'}
          </Button>
        </>
      }
    >
      <form
        id="st-project-form"
        className="st-project-form"
        onSubmit={handleSubmit}
        noValidate
      >
        {displayedError ? (
          <div className="st-project-form__alert" role="alert">
            <Icon name="risk" size={15} />
            <div className="st-project-form__alert-body">
              <span>{displayedError}</span>
              {displayedErrorCode ? (
                <span className="st-project-form__alert-code">
                  Code: {displayedErrorCode}
                </span>
              ) : null}
            </div>
          </div>
        ) : null}

        <div className="st-project-form__team-box" role="status">
          <div className="st-project-form__team-label">Parent Team</div>
          <div className="st-project-form__team-value">
            <span>{resolvedTeamName}</span>
            <Badge variant="blue">Team Timezone: {resolvedTeamTimezone}</Badge>
          </div>
        </div>

        <div className="st-project-form__field">
          <label htmlFor="project-form-name" className="st-project-form__label">
            Project Name
            <span className="st-project-form__required" aria-hidden="true">
              *
            </span>
          </label>
          <input
            id="project-form-name"
            type="text"
            className={`st-project-form__input ${
              errors.name ? 'st-project-form__input--error' : ''
            }`}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              if (errors.name) {
                setErrors((prev) => ({ ...prev, name: undefined }));
              }
              clearServerErrors();
            }}
            placeholder="e.g., Workload Analytics Sprint"
            aria-required="true"
            aria-invalid={errors.name ? 'true' : 'false'}
            aria-describedby={
              errors.name ? 'project-form-name-error' : 'project-form-name-hint'
            }
            disabled={isSubmitting}
          />
          {errors.name ? (
            <span
              id="project-form-name-error"
              className="st-project-form__error"
              role="alert"
            >
              {errors.name}
            </span>
          ) : (
            <span id="project-form-name-hint" className="st-project-form__hint">
              {PROJECT_NAME_MIN}–{PROJECT_NAME_MAX} characters.
            </span>
          )}
        </div>

        <div className="st-project-form__field">
          <div className="st-project-form__label-row">
            <label
              id="project-form-description-label"
              htmlFor="project-form-description"
              className="st-project-form__label"
            >
              Description
            </label>
            <span className="st-project-form__counter tabular-nums">
              {description.trim().length} / {PROJECT_DESCRIPTION_MAX}
            </span>
          </div>
          <textarea
            id="project-form-description"
            className={`st-project-form__textarea ${
              errors.description ? 'st-project-form__input--error' : ''
            }`}
            value={description}
            onChange={(event) => {
              setDescription(event.target.value);
              if (errors.description) {
                setErrors((prev) => ({ ...prev, description: undefined }));
              }
              clearServerErrors();
            }}
            placeholder="Optional project scope summary or milestone objective..."
            aria-labelledby="project-form-description-label"
            aria-invalid={errors.description ? 'true' : 'false'}
            aria-describedby={
              errors.description ? 'project-form-description-error' : undefined
            }
            disabled={isSubmitting}
          />
          {errors.description ? (
            <span
              id="project-form-description-error"
              className="st-project-form__error"
              role="alert"
            >
              {errors.description}
            </span>
          ) : null}
        </div>

        <div className="st-project-form__field">
          <div className="st-project-form__label-row">
            <label
              htmlFor="project-form-timezone"
              className="st-project-form__label"
            >
              Timezone Override (Optional)
            </label>
            {timezone.trim() ? (
              <button
                type="button"
                className="st-project-form__clear-tz"
                onClick={() => {
                  setTimezone('');
                  if (errors.timezone) {
                    setErrors((prev) => ({ ...prev, timezone: undefined }));
                  }
                  clearServerErrors();
                }}
                disabled={isSubmitting}
              >
                Inherit team timezone
              </button>
            ) : null}
          </div>
          <input
            id="project-form-timezone"
            type="text"
            list="st-project-timezone-options"
            className={`st-project-form__input ${
              errors.timezone ? 'st-project-form__input--error' : ''
            }`}
            value={timezone}
            onChange={(event) => {
              setTimezone(event.target.value);
              if (errors.timezone) {
                setErrors((prev) => ({ ...prev, timezone: undefined }));
              }
              clearServerErrors();
            }}
            placeholder={`Leave empty to inherit (${resolvedTeamTimezone})`}
            aria-invalid={errors.timezone ? 'true' : 'false'}
            aria-describedby={
              errors.timezone
                ? 'project-form-timezone-error'
                : 'project-form-timezone-hint'
            }
            disabled={isSubmitting}
          />
          <datalist id="st-project-timezone-options">
            {COMMON_TIMEZONE_SUGGESTIONS.map((tz) => (
              <option key={tz} value={tz} />
            ))}
          </datalist>
          {errors.timezone ? (
            <span
              id="project-form-timezone-error"
              className="st-project-form__error"
              role="alert"
            >
              {errors.timezone}
            </span>
          ) : (
            <span id="project-form-timezone-hint" className="st-project-form__hint">
              {timezone.trim()
                ? `Override active: ${timezone.trim()}`
                : `Inherits parent team timezone (${resolvedTeamTimezone}).`}
            </span>
          )}
        </div>
      </form>
    </Modal>
  );
}

export default ProjectFormModal;
