import { PROJECT_STATUSES } from '../../utils/projectPermissions.js';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import Icon from '../Icon.jsx';
import './ProjectList.css';

function ProjectProgressCell({ metrics, isArchived }) {
  const isAllCompleted =
    metrics.taskCount > 0 && metrics.completedCount === metrics.taskCount;

  return (
    <div className="st-project-progress-stack">
      <div className="st-project-progress">
        <div className="st-project-progress__bar" aria-hidden="true">
          <div
            className={`st-project-progress__fill ${
              isAllCompleted ? 'st-project-progress__fill--completed' : ''
            }`}
            style={{ width: `${metrics.averageProgress}%` }}
          />
        </div>
        <span className="st-project-progress__value">
          {metrics.averageProgress}%
        </span>
      </div>
      <div className="st-project-progress__meta">
        <span>
          {metrics.completedCount}/{metrics.taskCount} tasks done
        </span>
        {!isArchived && metrics.overdueCount > 0 ? (
          <Badge variant="red">{metrics.overdueCount} overdue</Badge>
        ) : null}
      </div>
    </div>
  );
}

function ProjectLeaderCell({ leaderState, leaderName }) {
  if (!leaderState.ok) {
    return (
      <Badge variant="red" title={leaderState.error || undefined}>
        Invalid Leader State
      </Badge>
    );
  }

  if (leaderName) {
    return <span>{leaderName}</span>;
  }

  return <span className="st-project-row__muted">Unassigned</span>;
}

function ProjectList({ projectRows, onSelectProject, onEditProject }) {
  return (
    <div className="st-project-list">
      {/* Desktop Table */}
      <div className="st-project-list__desktop">
        <table className="st-project-table">
          <thead>
            <tr>
              <th scope="col">Project</th>
              <th scope="col">Team &amp; Timezone</th>
              <th scope="col">Project Leader</th>
              <th scope="col">Members</th>
              <th scope="col">Task Progress</th>
              <th scope="col">Status</th>
              <th scope="col">Actions</th>
            </tr>
          </thead>
          <tbody>
            {projectRows.map((row) => {
              const {
                project,
                effectiveTimezone,
                isTimezoneInherited,
                leaderState,
                leaderName,
                metrics,
                canEdit,
              } = row;
              const isArchived = project.status === PROJECT_STATUSES.ARCHIVED;

              return (
                <tr key={project.id}>
                  <td>
                    <div className="st-project-row__title">
                      <button
                        type="button"
                        className="st-project-row__title-btn"
                        onClick={() => onSelectProject(project)}
                      >
                        {project.name}
                      </button>
                    </div>
                    <div className="st-project-row__id">{project.id}</div>
                    {project.description ? (
                      <div className="st-project-row__desc">
                        {project.description}
                      </div>
                    ) : null}
                  </td>

                  <td>
                    <div className="st-project-row__team">
                      {project.teamName || project.teamId}
                    </div>
                    <div className="st-project-row__tz">
                      {effectiveTimezone} ·{' '}
                      {isTimezoneInherited ? 'Inherited' : 'Override'}
                    </div>
                  </td>

                  <td>
                    <ProjectLeaderCell
                      leaderState={leaderState}
                      leaderName={leaderName}
                    />
                  </td>

                  <td className="tabular-nums">
                    {metrics.memberCount}{' '}
                    {metrics.memberCount === 1 ? 'member' : 'members'}
                  </td>

                  <td>
                    <ProjectProgressCell
                      metrics={metrics}
                      isArchived={isArchived}
                    />
                  </td>

                  <td>
                    <Badge variant={isArchived ? 'neutral' : 'green'} dot>
                      {isArchived ? 'Archived' : 'Active'}
                    </Badge>
                  </td>

                  <td>
                    <div className="st-project-row__actions">
                      <Button
                        variant="secondary"
                        size="sm"
                        onClick={() => onSelectProject(project)}
                      >
                        <Icon name="eye" size={14} />
                        <span>View Details</span>
                      </Button>
                      {canEdit ? (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => onEditProject(project)}
                        >
                          <Icon name="edit" size={14} />
                          <span>Edit Project</span>
                        </Button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>

      {/* Mobile & Tablet Stacked List */}
      <ul className="st-project-list__mobile">
        {projectRows.map((row) => {
          const {
            project,
            effectiveTimezone,
            isTimezoneInherited,
            leaderState,
            leaderName,
            metrics,
            canEdit,
          } = row;
          const isArchived = project.status === PROJECT_STATUSES.ARCHIVED;

          return (
            <li key={project.id} className="st-project-mobile-card">
              <div className="st-project-mobile-card__top">
                <div>
                  <div className="st-project-row__title">
                    <button
                      type="button"
                      className="st-project-row__title-btn"
                      onClick={() => onSelectProject(project)}
                    >
                      {project.name}
                    </button>
                  </div>
                  <div className="st-project-row__id">{project.id}</div>
                </div>
                <Badge variant={isArchived ? 'neutral' : 'green'} dot>
                  {isArchived ? 'Archived' : 'Active'}
                </Badge>
              </div>

              {project.description ? (
                <p className="st-project-row__desc">{project.description}</p>
              ) : null}

              <div className="st-project-mobile-card__meta">
                <span>{project.teamName || project.teamId}</span>
                <span>·</span>
                <span>
                  {effectiveTimezone} (
                  {isTimezoneInherited ? 'Inherited' : 'Override'})
                </span>
                <span>·</span>
                <span>
                  Leader:{' '}
                  <ProjectLeaderCell
                    leaderState={leaderState}
                    leaderName={leaderName}
                  />
                </span>
                <span>·</span>
                <span className="tabular-nums">
                  {metrics.memberCount}{' '}
                  {metrics.memberCount === 1 ? 'member' : 'members'}
                </span>
              </div>

              <div className="st-project-mobile-card__bottom">
                <ProjectProgressCell
                  metrics={metrics}
                  isArchived={isArchived}
                />
                <div className="st-project-row__actions">
                  <Button
                    variant="secondary"
                    size="sm"
                    onClick={() => onSelectProject(project)}
                  >
                    <Icon name="eye" size={14} />
                    <span>View Details</span>
                  </Button>
                  {canEdit ? (
                    <Button
                      variant="ghost"
                      size="sm"
                      onClick={() => onEditProject(project)}
                    >
                      <Icon name="edit" size={14} />
                      <span>Edit Project</span>
                    </Button>
                  ) : null}
                </div>
              </div>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export default ProjectList;
