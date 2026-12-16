import { useState } from 'react';
import {
  canEditTask,
  canReopenTask,
  canUpdateTaskProgress,
  deriveStatusFromProgress,
  getLocalTodayDateString,
  isTaskOverdue,
  TASK_STATUSES,
} from '../../utils/taskPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import Drawer from '../Drawer.jsx';
import Icon from '../Icon.jsx';
import './TaskDetailDrawer.css';

const TASK_DESCRIPTION_MAX = 500;

const STATUS_META = {
  [TASK_STATUSES.PENDING]: { label: 'Pending', variant: 'amber' },
  [TASK_STATUSES.IN_PROGRESS]: { label: 'In Progress', variant: 'blue' },
  [TASK_STATUSES.COMPLETED]: { label: 'Completed', variant: 'green' },
};

const PRIORITY_META = {
  low: { label: 'Low', variant: 'neutral' },
  medium: { label: 'Medium', variant: 'neutral' },
  high: { label: 'High', variant: 'blue' },
};

function formatDate(dateString) {
  if (!dateString) return 'No Deadline';
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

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

function TaskDetailDrawer({
  task,
  mode,
  currentRole,
  onClose,
  onSaveEdit,
  onSaveProgress,
  onCompleteTask,
  onReopenTask,
  onArchiveTask,
  isMutating = false,
  actionError = '',
}) {
  const isSoloLive = mode === 'solo';
  const maxProgressInput = isSoloLive ? 99 : 100;
  const initialDraftProgress =
    isSoloLive && (task?.progress ?? 0) > 99 ? 99 : (task?.progress ?? 0);

  const [isEditing, setIsEditing] = useState(false);
  const [editTitle, setEditTitle] = useState(task?.title || '');
  const [editDescription, setEditDescription] = useState(
    task?.description || '',
  );
  const [editPriority, setEditPriority] = useState(task?.priority || 'medium');
  const [editDueDate, setEditDueDate] = useState(task?.dueDate || '');
  const [editErrors, setEditErrors] = useState({});

  const [draftProgress, setDraftProgress] = useState(initialDraftProgress);

  const [isReopening, setIsReopening] = useState(false);
  const [reopenProgress, setReopenProgress] = useState(90);
  const [reopenReason, setReopenReason] = useState('');
  const [reopenErrors, setReopenErrors] = useState({});
  const [isConfirmingArchive, setIsConfirmingArchive] = useState(false);

  if (!task) {
    return null;
  }

  const formattedTaskId =
    typeof task.id === 'number' ? `Task #${task.id}` : task.id;
  const todayDate = getLocalTodayDateString();
  const overdue = isTaskOverdue(task, todayDate);
  const statusInfo =
    STATUS_META[task.status] || STATUS_META[TASK_STATUSES.PENDING];
  const priorityInfo = PRIORITY_META[task.priority] || PRIORITY_META.medium;

  const allowEdit = canEditTask(task, currentRole, mode);
  const allowProgress = canUpdateTaskProgress(task, currentRole, mode);
  const allowReopen = canReopenTask(task, currentRole, mode);
  const allowArchive =
    isSoloLive && !task.isArchived && typeof onArchiveTask === 'function';

  const scopeLabel =
    mode === 'solo'
      ? 'Private Solo Workspace'
      : task.projectName
        ? `${task.projectName} (Project)`
        : task.teamName;

  const draftStatus = deriveStatusFromProgress(draftProgress);
  const hasProgressChange = draftProgress !== task.progress;

  const completionHistory = task.completionHistory || [];
  const reopenHistory = task.reopenHistory || [];
  const latestCompletion =
    completionHistory[completionHistory.length - 1] || null;

  const combinedHistory = [
    ...completionHistory.map((entry, index) => ({
      kind: 'completed',
      key: entry.id || `completed-${entry.completedAt}-${index}`,
      label: `Completed #${index + 1}`,
      timestamp: entry.completedAt,
      actorName: entry.completedByName || 'Account Owner',
      reason: null,
    })),
    ...reopenHistory.map((entry, index) => ({
      kind: 'reopened',
      key: entry.id || `reopened-${entry.reopenedAt}-${index}`,
      label: `Reopened #${index + 1} · ${entry.progress}%`,
      timestamp: entry.reopenedAt,
      actorName: entry.reopenedByName || 'Account Owner',
      reason: entry.reason,
    })),
  ].sort((a, b) => (a.timestamp || '').localeCompare(b.timestamp || ''));

  const handleEditSubmit = async (event) => {
    event.preventDefault();
    const trimmedTitle = editTitle.trim();
    const trimmedDescription = editDescription.trim();
    const nextErrors = {};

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

    setEditErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const result = await onSaveEdit(task.id, mode, {
      title: trimmedTitle,
      description: trimmedDescription,
      priority: editPriority,
      dueDate: editDueDate || null,
    });
    if (!result || result.ok !== false) {
      setIsEditing(false);
    }
  };

  const handleCancelEdit = () => {
    setEditTitle(task.title);
    setEditDescription(task.description || '');
    setEditPriority(task.priority);
    setEditDueDate(task.dueDate || '');
    setEditErrors({});
    setIsEditing(false);
  };

  const handleProgressNumberChange = (rawValue) => {
    const parsed = Number.parseInt(rawValue, 10);
    if (Number.isNaN(parsed)) {
      setDraftProgress(0);
      return;
    }
    setDraftProgress(Math.max(0, Math.min(maxProgressInput, parsed)));
  };

  const handleReopenProgressChange = (rawValue) => {
    const parsed = Number.parseInt(rawValue, 10);
    if (Number.isNaN(parsed)) {
      setReopenProgress(1);
      return;
    }
    setReopenProgress(Math.max(1, Math.min(99, parsed)));
  };

  const handleReopenSubmit = async (event) => {
    event.preventDefault();
    const trimmedReason = reopenReason.trim();
    const nextErrors = {};

    if (!trimmedReason) {
      nextErrors.reason = 'A reason is required to reopen a completed task.';
    } else if (trimmedReason.length < 3) {
      nextErrors.reason = 'Please provide at least 3 characters for the reason.';
    }

    if (reopenProgress < 1 || reopenProgress > 99) {
      nextErrors.progress = 'Reopening progress must be between 1% and 99%.';
    }

    setReopenErrors(nextErrors);
    if (Object.keys(nextErrors).length > 0) {
      return;
    }

    const result = await onReopenTask(task.id, mode, {
      progress: reopenProgress,
      reason: trimmedReason,
    });
    if (!result || result.ok !== false) {
      setIsReopening(false);
      setReopenReason('');
      setReopenErrors({});
    }
  };

  return (
    <Drawer
      isOpen={Boolean(task)}
      title={task.title}
      subtitle={`${formattedTaskId} · ${scopeLabel}`}
      size="lg"
      onClose={onClose}
      footer={
        <>
          <span className="st-detail-drawer__muted" style={{ marginRight: 'auto' }}>
            {isSoloLive
              ? 'Changes are saved directly to your Solo Workspace.'
              : 'Local preview only — changes are not saved to MySQL.'}
          </span>
          <Button variant="secondary" size="md" onClick={onClose}>
            Close
          </Button>
        </>
      }
    >
      <div className="st-detail-drawer">
        {actionError ? (
          <div
            className="st-detail-drawer__notice st-detail-drawer__notice--amber"
            role="alert"
          >
            <Icon name="risk" size={15} />
            <span>{actionError}</span>
          </div>
        ) : null}
        <div className="st-detail-drawer__badges">
          <Badge variant={statusInfo.variant} dot>
            {statusInfo.label}
          </Badge>
          {overdue ? <Badge variant="red">Overdue</Badge> : null}
          <Badge variant={priorityInfo.variant}>
            Task Priority: {priorityInfo.label}
          </Badge>
          {reopenHistory.length > 0 ? (
            <Badge variant="blue">
              Reopened ({reopenHistory.length})
            </Badge>
          ) : null}
        </div>

        <div className="st-detail-drawer__meta-grid">
          <div className="st-detail-drawer__meta-item">
            <span className="st-detail-drawer__meta-label">Workspace / Scope</span>
            <span className="st-detail-drawer__meta-value">{scopeLabel}</span>
          </div>

          <div className="st-detail-drawer__meta-item">
            <span className="st-detail-drawer__meta-label">Task Priority</span>
            <span className="st-detail-drawer__meta-value">
              {priorityInfo.label}
            </span>
            <span className="st-detail-drawer__muted">
              Indicates how important this task is.
            </span>
          </div>

          <div className="st-detail-drawer__meta-item">
            <span className="st-detail-drawer__meta-label">Due Date</span>
            <span
              className={`st-detail-drawer__meta-value tabular-nums ${
                overdue ? 'st-detail-drawer__meta-value--overdue' : ''
              }`}
            >
              {formatDate(task.dueDate)}
            </span>
          </div>

          {mode === 'team' ? (
            <div className="st-detail-drawer__meta-item">
              <span className="st-detail-drawer__meta-label">Assignee</span>
              <span className="st-detail-drawer__meta-value">
                {task.assigneeName}
              </span>
            </div>
          ) : null}

          <div className="st-detail-drawer__meta-item">
            <span className="st-detail-drawer__meta-label">Last Updated</span>
            <span className="st-detail-drawer__meta-value">
              {formatTimestamp(task.updatedAt)}
            </span>
          </div>
        </div>

        {mode === 'team' && task.pendingRequestTypes?.length > 0 ? (
          <div
            className="st-detail-drawer__notice st-detail-drawer__notice--amber"
            role="status"
          >
            <Icon name="shield" size={15} />
            <span>
              This task has open request indicator(s). Change and deletion
              approval workflows are scheduled for Stages C–D.
            </span>
          </div>
        ) : null}

        {/* Description & Direct Edit */}
        <section className="st-detail-drawer__section">
          <div className="st-detail-drawer__section-head">
            <h3 className="st-detail-drawer__section-title">
              Task Details
            </h3>
            {allowEdit && !isEditing ? (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => setIsEditing(true)}
              >
                <Icon name="edit" size={14} />
                <span>Edit Task</span>
              </Button>
            ) : null}
          </div>

          {isEditing && allowEdit ? (
            <form className="st-detail-form" onSubmit={handleEditSubmit} noValidate>
              <div className="st-detail-form__field">
                <label htmlFor="detail-edit-title" className="st-detail-form__label">
                  Title
                  <span className="st-detail-form__required" aria-hidden="true">
                    *
                  </span>
                </label>
                <input
                  id="detail-edit-title"
                  type="text"
                  className={`st-detail-form__input ${
                    editErrors.title ? 'st-detail-form__input--error' : ''
                  }`}
                  value={editTitle}
                  onChange={(event) => {
                    setEditTitle(event.target.value);
                    if (editErrors.title) {
                      setEditErrors((prev) => ({ ...prev, title: undefined }));
                    }
                  }}
                  maxLength={120}
                  aria-invalid={editErrors.title ? 'true' : 'false'}
                  aria-describedby={
                    editErrors.title ? 'detail-edit-title-error' : undefined
                  }
                />
                {editErrors.title ? (
                  <span
                    id="detail-edit-title-error"
                    className="st-detail-form__error"
                    role="alert"
                  >
                    {editErrors.title}
                  </span>
                ) : null}
              </div>

              <div className="st-detail-form__field">
                <label
                  htmlFor="detail-edit-description"
                  className="st-detail-form__label"
                >
                  Description
                </label>
                <textarea
                  id="detail-edit-description"
                  className={`st-detail-form__textarea ${
                    editErrors.description ? 'st-detail-form__input--error' : ''
                  }`}
                  value={editDescription}
                  onChange={(event) => {
                    setEditDescription(event.target.value);
                    if (editErrors.description) {
                      setEditErrors((prev) => ({
                        ...prev,
                        description: undefined,
                      }));
                    }
                  }}
                  placeholder="Optional notes, acceptance criteria, or checklist details (up to 500 trimmed characters)..."
                  aria-invalid={editErrors.description ? 'true' : 'false'}
                  aria-describedby={
                    editErrors.description
                      ? 'detail-edit-description-hint detail-edit-description-error'
                      : 'detail-edit-description-hint'
                  }
                />
                <span
                  id="detail-edit-description-hint"
                  className="st-detail-drawer__muted tabular-nums"
                >
                  {editDescription.trim().length} / {TASK_DESCRIPTION_MAX}{' '}
                  characters (trimmed)
                </span>
                {editErrors.description ? (
                  <span
                    id="detail-edit-description-error"
                    className="st-detail-form__error"
                    role="alert"
                  >
                    {editErrors.description}
                  </span>
                ) : null}
              </div>

              <div className="st-detail-form__grid-2">
                <div className="st-detail-form__field">
                  <label
                    htmlFor="detail-edit-priority"
                    className="st-detail-form__label"
                  >
                    Task Priority
                  </label>
                  <select
                    id="detail-edit-priority"
                    className="st-detail-form__select"
                    value={editPriority}
                    aria-describedby="detail-edit-priority-hint"
                    onChange={(event) => setEditPriority(event.target.value)}
                  >
                    <option value="low">Low</option>
                    <option value="medium">Medium</option>
                    <option value="high">High</option>
                  </select>
                  <span
                    id="detail-edit-priority-hint"
                    className="st-detail-drawer__muted"
                  >
                    Indicates how important this task is.
                  </span>
                </div>

                <div className="st-detail-form__field">
                  <label
                    htmlFor="detail-edit-due-date"
                    className="st-detail-form__label"
                  >
                    Due Date
                  </label>
                  <div className="st-detail-form__date-row">
                    <input
                      id="detail-edit-due-date"
                      type="date"
                      className="st-detail-form__input"
                      value={editDueDate}
                      onChange={(event) => setEditDueDate(event.target.value)}
                    />
                    {editDueDate ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        onClick={() => setEditDueDate('')}
                        title="Clear due date (No Deadline)"
                      >
                        Clear
                      </Button>
                    ) : null}
                  </div>
                  <span className="st-detail-drawer__muted">
                    {isSoloLive
                      ? 'Optional target completion date.'
                      : 'Optional — recommended for team and project planning.'}
                  </span>
                </div>
              </div>

              <div className="st-detail-form__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isMutating}
                  onClick={handleCancelEdit}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  size="sm"
                  disabled={isMutating}
                >
                  {isMutating ? 'Saving...' : 'Save Changes'}
                </Button>
              </div>
            </form>
          ) : (
            <>
              <p className="st-detail-drawer__description">
                {task.description || 'No description provided.'}
              </p>
              {!allowEdit && mode === 'team' ? (
                <p className="st-detail-drawer__muted">
                  Direct editing of official task title, description, task
                  priority, and due date is restricted to the Team Leader.
                </p>
              ) : null}
            </>
          )}
        </section>

        {/* Progress & Status Management (Active Tasks) vs Reopen (Completed Tasks) */}
        {task.status !== TASK_STATUSES.COMPLETED ? (
          <section className="st-detail-drawer__section">
            <div className="st-detail-drawer__section-head">
              <h3 className="st-detail-drawer__section-title">
                Progress & Status
              </h3>
              <Badge variant={STATUS_META[draftStatus].variant} dot>
                {STATUS_META[draftStatus].label} ({draftProgress}%)
              </Badge>
            </div>

            {allowProgress ? (
              <div className="st-progress-control">
                <div className="st-detail-form__field">
                  <label
                    htmlFor="detail-progress-range"
                    className="st-detail-form__label"
                  >
                    Completion Progress
                  </label>
                  <div className="st-progress-control__slider-row">
                    <input
                      id="detail-progress-range"
                      type="range"
                      min="0"
                      max={maxProgressInput}
                      className="st-progress-control__range"
                      value={draftProgress}
                      disabled={isMutating}
                      onChange={(event) =>
                        handleProgressNumberChange(event.target.value)
                      }
                    />
                    <input
                      type="number"
                      min="0"
                      max={maxProgressInput}
                      aria-label="Progress percentage"
                      className="st-progress-control__number"
                      value={draftProgress}
                      disabled={isMutating}
                      onChange={(event) =>
                        handleProgressNumberChange(event.target.value)
                      }
                    />
                  </div>
                </div>

                <div className="st-progress-control__status-row">
                  <span className="st-detail-form__label">
                    {isSoloLive ? 'Progress Status' : 'Derived Status (Automatic)'}
                  </span>
                  <Badge variant={STATUS_META[draftStatus].variant} dot>
                    {STATUS_META[draftStatus].label}
                  </Badge>
                </div>

                <span className="st-detail-drawer__muted">
                  {isSoloLive
                    ? '0% = Pending · 1–99% = In Progress. Progress updates never auto-complete a task — use Mark Complete when finished.'
                    : `0% = Pending · 1–99% = In Progress · 100% = Completed.${
                        draftStatus === TASK_STATUSES.COMPLETED
                          ? ' Saving at 100% will record a completion entry.'
                          : ''
                      }`}
                </span>

                <div className="st-detail-form__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={!hasProgressChange || isMutating}
                    onClick={() =>
                      onSaveProgress(task.id, mode, draftProgress)
                    }
                  >
                    {isMutating ? 'Saving...' : 'Save Progress'}
                  </Button>
                  {isSoloLive && typeof onCompleteTask === 'function' ? (
                    <Button
                      variant="primary"
                      size="sm"
                      disabled={isMutating}
                      onClick={() => onCompleteTask(task.id, mode)}
                    >
                      <Icon name="check" size={14} />
                      <span>Mark Complete (100%)</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : (
              <p className="st-detail-drawer__muted">
                Progress is currently <strong>{task.progress}%</strong>. Only
                the assigned member or Team Leader can update task progress.
              </p>
            )}
          </section>
        ) : (
          <section className="st-detail-drawer__section">
            <div className="st-detail-drawer__section-head">
              <h3 className="st-detail-drawer__section-title">
                Completed Task
              </h3>
              {allowReopen && !isReopening ? (
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => setIsReopening(true)}
                >
                  <Icon name="reopen" size={14} />
                  <span>Reopen Task</span>
                </Button>
              ) : null}
            </div>

            {latestCompletion ? (
              <p className="st-detail-drawer__muted">
                Last completed by{' '}
                <strong>{latestCompletion.completedByName}</strong> on{' '}
                {formatTimestamp(latestCompletion.completedAt)}.
              </p>
            ) : null}

            {!allowReopen ? (
              <p className="st-detail-drawer__muted">
                Only an authorized assignee or Team Leader can reopen a
                completed task.
              </p>
            ) : null}

            {isReopening && allowReopen ? (
              <form
                className="st-reopen-box"
                onSubmit={handleReopenSubmit}
                noValidate
              >
                <div className="st-detail-drawer__notice" role="status">
                  <Icon name="info" size={15} />
                  <span>
                    Reopening changes status to <strong>In Progress</strong>,
                    preserves all previous completion history, and keeps the
                    original due date ({formatDate(task.dueDate)}).
                  </span>
                </div>

                <div className="st-detail-form__field">
                  <label
                    htmlFor="reopen-progress-range"
                    className="st-detail-form__label"
                  >
                    Reopening Progress (1%–99%)
                  </label>
                  <div className="st-progress-control__slider-row">
                    <input
                      id="reopen-progress-range"
                      type="range"
                      min="1"
                      max="99"
                      className="st-progress-control__range"
                      value={reopenProgress}
                      onChange={(event) =>
                        handleReopenProgressChange(event.target.value)
                      }
                    />
                    <input
                      type="number"
                      min="1"
                      max="99"
                      aria-label="Reopening progress percentage"
                      className="st-progress-control__number"
                      value={reopenProgress}
                      onChange={(event) =>
                        handleReopenProgressChange(event.target.value)
                      }
                    />
                  </div>
                  {reopenErrors.progress ? (
                    <span className="st-detail-form__error" role="alert">
                      {reopenErrors.progress}
                    </span>
                  ) : null}
                </div>

                <div className="st-detail-form__field">
                  <label
                    htmlFor="reopen-reason"
                    className="st-detail-form__label"
                  >
                    Reason for Reopening
                    <span
                      className="st-detail-form__required"
                      aria-hidden="true"
                    >
                      *
                    </span>
                  </label>
                  <textarea
                    id="reopen-reason"
                    className={`st-detail-form__textarea ${
                      reopenErrors.reason ? 'st-detail-form__input--error' : ''
                    }`}
                    value={reopenReason}
                    onChange={(event) => {
                      setReopenReason(event.target.value);
                      if (reopenErrors.reason) {
                        setReopenErrors((prev) => ({
                          ...prev,
                          reason: undefined,
                        }));
                      }
                    }}
                    placeholder="Explain why this completed task needs further work..."
                    maxLength={400}
                    aria-invalid={reopenErrors.reason ? 'true' : 'false'}
                    aria-describedby={
                      reopenErrors.reason ? 'reopen-reason-error' : undefined
                    }
                  />
                  {reopenErrors.reason ? (
                    <span
                      id="reopen-reason-error"
                      className="st-detail-form__error"
                      role="alert"
                    >
                      {reopenErrors.reason}
                    </span>
                  ) : null}
                </div>

                <div className="st-detail-form__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    disabled={isMutating}
                    onClick={() => {
                      setIsReopening(false);
                      setReopenReason('');
                      setReopenProgress(90);
                      setReopenErrors({});
                    }}
                  >
                    Cancel
                  </Button>
                  <Button
                    type="submit"
                    variant="primary"
                    size="sm"
                    disabled={isMutating}
                  >
                    {isMutating ? 'Reopening...' : 'Confirm Reopen'}
                  </Button>
                </div>
              </form>
            ) : null}
          </section>
        )}

        {allowArchive ? (
          <section className="st-detail-drawer__section">
            <div className="st-detail-drawer__section-head">
              <h3 className="st-detail-drawer__section-title">Archive Task</h3>
              {!isConfirmingArchive ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => setIsConfirmingArchive(true)}
                >
                  Archive Task
                </Button>
              ) : null}
            </div>
            <p className="st-detail-drawer__muted">
              Archiving removes this task from your active Solo Workspace list
              while preserving completion and reopen records.
            </p>
            {isConfirmingArchive ? (
              <div className="st-detail-form__actions">
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => setIsConfirmingArchive(false)}
                >
                  Cancel
                </Button>
                <Button
                  variant="primary"
                  size="sm"
                  disabled={isMutating}
                  onClick={() => onArchiveTask(task.id, mode)}
                >
                  {isMutating ? 'Archiving...' : 'Confirm Archive'}
                </Button>
              </div>
            ) : null}
          </section>
        ) : null}

        {/* Completion & Reopen History */}
        {combinedHistory.length > 0 ? (
          <section className="st-detail-drawer__section">
            <h3 className="st-detail-drawer__section-title">
              {isSoloLive
                ? 'Completion & Reopen History'
                : 'Completion & Reopen History (Local Preview)'}
            </h3>

            <ul className="st-history-list">
              {combinedHistory.map((entry) => (
                <li key={entry.key} className="st-history-item">
                  <div className="st-history-item__head">
                    <Badge
                      variant={entry.kind === 'completed' ? 'green' : 'amber'}
                      dot
                    >
                      {entry.label}
                    </Badge>
                    <span className="st-history-item__time">
                      {formatTimestamp(entry.timestamp)}
                    </span>
                  </div>
                  <span className="st-history-item__reason">
                    {entry.kind === 'completed' ? (
                      <>
                        Marked completed by <strong>{entry.actorName}</strong>.
                      </>
                    ) : (
                      <>
                        Reopened by <strong>{entry.actorName}</strong>: “
                        {entry.reason}”
                      </>
                    )}
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}
      </div>
    </Drawer>
  );
}

export default TaskDetailDrawer;
