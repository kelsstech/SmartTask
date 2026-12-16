import {
  getLocalTodayDateString,
  getSoloTaskActionLabel,
  getTeamTaskActionLabel,
  isTaskOverdue,
  REQUEST_TYPES,
  TASK_STATUSES,
} from '../../utils/taskPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import './TaskList.css';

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

const PENDING_REQUEST_META = {
  [REQUEST_TYPES.DEADLINE_PRIORITY_CHANGE]: {
    label: 'Change Pending',
    variant: 'amber',
  },
  [REQUEST_TYPES.TASK_DELETION]: {
    label: 'Deletion Pending',
    variant: 'red',
  },
  [REQUEST_TYPES.TASK_REASSIGNMENT]: {
    label: 'Reassignment Pending',
    variant: 'amber',
  },
  [REQUEST_TYPES.TASK_CREATION]: {
    label: 'Approval Pending',
    variant: 'blue',
  },
};

function formatDueDate(dateString) {
  if (!dateString) return 'No Deadline';
  const parsed = new Date(`${dateString}T00:00:00`);
  if (Number.isNaN(parsed.getTime())) return dateString;
  return parsed.toLocaleDateString('en-US', {
    month: 'short',
    day: '2-digit',
    year: 'numeric',
  });
}

function TaskProgressCell({ progress, status }) {
  return (
    <div className="st-task-progress">
      <div className="st-task-progress__bar" aria-hidden="true">
        <div
          className={`st-task-progress__fill ${
            status === TASK_STATUSES.COMPLETED
              ? 'st-task-progress__fill--completed'
              : ''
          }`}
          style={{ width: `${progress}%` }}
        />
      </div>
      <span className="st-task-progress__value">{progress}%</span>
    </div>
  );
}

function TaskList({ mode, tasks, currentRole, onSelectTask }) {
  const isTeamMode = mode === 'team';
  const todayDate = getLocalTodayDateString();

  return (
    <div className="st-task-list">
      {/* Desktop Table */}
      <div className="st-task-list__desktop">
        <table className="st-task-table">
          <thead>
            <tr>
              <th scope="col">Task</th>
              {isTeamMode ? <th scope="col">Scope</th> : null}
              {isTeamMode ? <th scope="col">Assignee</th> : null}
              <th scope="col">Status</th>
              <th scope="col">Task Priority</th>
              <th scope="col">Due Date</th>
              <th scope="col">Progress</th>
              {isTeamMode ? <th scope="col">Pending Request</th> : null}
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {tasks.map((task) => {
              const statusInfo =
                STATUS_META[task.status] || STATUS_META[TASK_STATUSES.PENDING];
              const priorityInfo =
                PRIORITY_META[task.priority] || PRIORITY_META.medium;
              const overdue = isTaskOverdue(task, todayDate);
              const actionLabel = isTeamMode
                ? getTeamTaskActionLabel(task, currentRole)
                : getSoloTaskActionLabel();

              return (
                <tr key={task.id}>
                  <td>
                    <div className="st-task-row__title">{task.title}</div>
                    <div className="st-task-row__id">
                      {typeof task.id === 'number' ? `#${task.id}` : task.id}
                    </div>
                  </td>

                  {isTeamMode ? (
                    <td>
                      {task.projectName ? (
                        <Badge variant="neutral">{task.projectName}</Badge>
                      ) : (
                        <Badge variant="neutral">{task.teamName}</Badge>
                      )}
                    </td>
                  ) : null}

                  {isTeamMode ? <td>{task.assigneeName}</td> : null}

                  <td>
                    <Badge variant={statusInfo.variant} dot>
                      {statusInfo.label}
                    </Badge>
                  </td>

                  <td>
                    <Badge variant={priorityInfo.variant}>
                      {priorityInfo.label}
                    </Badge>
                  </td>

                  <td>
                    <div className="st-task-row__due-stack">
                      <span
                        className={`st-task-row__due ${
                          overdue
                            ? 'st-task-row__due--overdue'
                            : !task.dueDate
                              ? 'st-task-row__muted'
                              : ''
                        }`}
                      >
                        {formatDueDate(task.dueDate)}
                      </span>
                      {overdue ? <Badge variant="red">Overdue</Badge> : null}
                    </div>
                  </td>

                  <td>
                    <TaskProgressCell
                      progress={task.progress}
                      status={task.status}
                    />
                  </td>

                  {isTeamMode ? (
                    <td>
                      {task.pendingRequestTypes?.length ? (
                        <div className="st-task-row__requests">
                          {task.pendingRequestTypes.map((reqType) => {
                            const meta = PENDING_REQUEST_META[reqType];
                            if (!meta) return null;
                            return (
                              <Badge key={reqType} variant={meta.variant}>
                                {meta.label}
                              </Badge>
                            );
                          })}
                        </div>
                      ) : (
                        <span className="st-task-row__muted">None</span>
                      )}
                    </td>
                  ) : null}

                  <td>
                    <Button
                      variant="secondary"
                      size="sm"
                      onClick={() => onSelectTask(task)}
                    >
                      {actionLabel}
                    </Button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile & Tablet Stacked List */}
      <ul className="st-task-list__mobile">
        {tasks.map((task) => {
          const statusInfo =
            STATUS_META[task.status] || STATUS_META[TASK_STATUSES.PENDING];
          const priorityInfo =
            PRIORITY_META[task.priority] || PRIORITY_META.medium;
          const overdue = isTaskOverdue(task, todayDate);
          const actionLabel = isTeamMode
            ? getTeamTaskActionLabel(task, currentRole)
            : getSoloTaskActionLabel();

          return (
            <li key={task.id} className="st-task-mobile-card">
              <div className="st-task-mobile-card__top">
                <div>
                  <div className="st-task-row__title">{task.title}</div>
                  <div className="st-task-row__id">
                    {typeof task.id === 'number' ? `#${task.id}` : task.id}
                  </div>
                </div>
                <Badge variant={statusInfo.variant} dot>
                  {statusInfo.label}
                </Badge>
              </div>

              <div className="st-task-mobile-card__meta">
                {isTeamMode ? (
                  <>
                    <span>{task.projectName || task.teamName}</span>
                    <span>·</span>
                    <span>Assignee: {task.assigneeName}</span>
                    <span>·</span>
                  </>
                ) : null}
                <Badge variant={priorityInfo.variant}>
                  Task Priority: {priorityInfo.label}
                </Badge>
                <span
                  className={`st-task-row__due ${
                    overdue
                      ? 'st-task-row__due--overdue'
                      : !task.dueDate
                        ? 'st-task-row__muted'
                        : ''
                  }`}
                >
                  {task.dueDate
                    ? `Due ${formatDueDate(task.dueDate)}`
                    : 'No Deadline'}
                </span>
                {overdue ? <Badge variant="red">Overdue</Badge> : null}
              </div>

              {isTeamMode && task.pendingRequestTypes?.length ? (
                <div className="st-task-row__requests">
                  {task.pendingRequestTypes.map((reqType) => {
                    const meta = PENDING_REQUEST_META[reqType];
                    if (!meta) return null;
                    return (
                      <Badge key={reqType} variant={meta.variant}>
                        {meta.label}
                      </Badge>
                    );
                  })}
                </div>
              ) : null}

              <div className="st-task-mobile-card__bottom">
                <TaskProgressCell
                  progress={task.progress}
                  status={task.status}
                />
                <Button
                  variant="secondary"
                  size="sm"
                  onClick={() => onSelectTask(task)}
                >
                  {actionLabel}
                </Button>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default TaskList;
