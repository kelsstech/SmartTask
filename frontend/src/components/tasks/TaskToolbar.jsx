import Button from '../Button.jsx';
import Icon from '../Icon.jsx';
import './TaskToolbar.css';

function TaskToolbar({
  searchQuery,
  onSearchChange,
  statusFilter,
  onStatusChange,
  priorityFilter,
  onPriorityChange,
  deadlineFilter,
  onDeadlineChange,
  scopeFilter,
  onScopeChange,
  scopeOptions = [],
  showScopeFilter = false,
  sortBy,
  onSortChange,
  hasActiveFilters,
  onResetFilters,
}) {
  return (
    <div className="st-task-toolbar" role="region" aria-label="Task filters">
      <div className="st-task-toolbar__field st-task-toolbar__field--search">
        <label htmlFor="task-search-input" className="st-task-toolbar__label">
          Search
        </label>
        <div className="st-task-toolbar__input-wrap">
          <span className="st-task-toolbar__search-icon" aria-hidden="true">
            <Icon name="search" size={14} />
          </span>
          <input
            id="task-search-input"
            type="text"
            className="st-task-toolbar__input"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search by task title or ID..."
          />
          {searchQuery ? (
            <button
              type="button"
              className="st-task-toolbar__clear-search"
              onClick={() => onSearchChange('')}
              aria-label="Clear search"
            >
              <Icon name="close" size={13} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="st-task-toolbar__field">
        <label htmlFor="task-status-filter" className="st-task-toolbar__label">
          Status
        </label>
        <select
          id="task-status-filter"
          className="st-task-toolbar__select"
          value={statusFilter}
          onChange={(event) => onStatusChange(event.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="pending">Pending</option>
          <option value="in_progress">In Progress</option>
          <option value="completed">Completed</option>
        </select>
      </div>

      <div className="st-task-toolbar__field">
        <label
          htmlFor="task-priority-filter"
          className="st-task-toolbar__label"
        >
          Task Priority
        </label>
        <select
          id="task-priority-filter"
          className="st-task-toolbar__select"
          value={priorityFilter}
          onChange={(event) => onPriorityChange(event.target.value)}
        >
          <option value="all">All priorities</option>
          <option value="high">High</option>
          <option value="medium">Medium</option>
          <option value="low">Low</option>
        </select>
      </div>

      <div className="st-task-toolbar__field">
        <label
          htmlFor="task-deadline-filter"
          className="st-task-toolbar__label"
        >
          Deadline
        </label>
        <select
          id="task-deadline-filter"
          className="st-task-toolbar__select"
          value={deadlineFilter}
          onChange={(event) => onDeadlineChange(event.target.value)}
        >
          <option value="all">All deadlines</option>
          <option value="overdue">Overdue</option>
          <option value="has_deadline">Has Deadline</option>
          <option value="no_deadline">No Deadline</option>
        </select>
      </div>

      {showScopeFilter ? (
        <div className="st-task-toolbar__field">
          <label htmlFor="task-scope-filter" className="st-task-toolbar__label">
            Team / Project
          </label>
          <select
            id="task-scope-filter"
            className="st-task-toolbar__select"
            value={scopeFilter}
            onChange={(event) => onScopeChange(event.target.value)}
          >
            <option value="all">All authorized scopes</option>
            {scopeOptions.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
      ) : null}

      <div className="st-task-toolbar__field">
        <label htmlFor="task-sort-select" className="st-task-toolbar__label">
          Sort By
        </label>
        <select
          id="task-sort-select"
          className="st-task-toolbar__select"
          value={sortBy}
          onChange={(event) => onSortChange(event.target.value)}
        >
          <option value="due_asc">Due Date (Soonest)</option>
          <option value="due_desc">Due Date (Latest)</option>
          <option value="priority_desc">Task Priority (High to Low)</option>
          <option value="progress_desc">Progress (High to Low)</option>
          <option value="updated_desc">Recently Updated</option>
        </select>
      </div>

      <div className="st-task-toolbar__actions">
        <Button
          variant="ghost"
          size="sm"
          disabled={!hasActiveFilters}
          onClick={onResetFilters}
        >
          Reset Filters
        </Button>
      </div>
    </div>
  );
}

export default TaskToolbar;
