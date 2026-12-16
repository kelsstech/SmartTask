import Button from '../Button.jsx';
import Icon from '../Icon.jsx';
import './ProjectToolbar.css';

function ProjectToolbar({
  searchQuery,
  onSearchChange,
  statusFilter,
  onStatusChange,
  leadershipFilter,
  onLeadershipChange,
  sortBy,
  onSortChange,
  hasActiveFilters,
  onResetFilters,
}) {
  return (
    <div
      className="st-project-toolbar"
      role="region"
      aria-label="Project filters"
    >
      <div className="st-project-toolbar__field st-project-toolbar__field--search">
        <label
          htmlFor="project-search-input"
          className="st-project-toolbar__label"
        >
          Search
        </label>
        <div className="st-project-toolbar__input-wrap">
          <span
            className="st-project-toolbar__search-icon"
            aria-hidden="true"
          >
            <Icon name="search" size={14} />
          </span>
          <input
            id="project-search-input"
            type="text"
            className="st-project-toolbar__input"
            value={searchQuery}
            onChange={(event) => onSearchChange(event.target.value)}
            placeholder="Search by project name or ID..."
          />
          {searchQuery ? (
            <button
              type="button"
              className="st-project-toolbar__clear-search"
              onClick={() => onSearchChange('')}
              aria-label="Clear project search"
            >
              <Icon name="close" size={13} />
            </button>
          ) : null}
        </div>
      </div>

      <div className="st-project-toolbar__field">
        <label
          htmlFor="project-status-filter"
          className="st-project-toolbar__label"
        >
          Status
        </label>
        <select
          id="project-status-filter"
          className="st-project-toolbar__select"
          value={statusFilter}
          onChange={(event) => onStatusChange(event.target.value)}
        >
          <option value="all">All statuses</option>
          <option value="active">Active</option>
          <option value="archived">Archived</option>
        </select>
      </div>

      <div className="st-project-toolbar__field">
        <label
          htmlFor="project-leadership-filter"
          className="st-project-toolbar__label"
        >
          Leadership
        </label>
        <select
          id="project-leadership-filter"
          className="st-project-toolbar__select"
          value={leadershipFilter}
          onChange={(event) => onLeadershipChange(event.target.value)}
        >
          <option value="all">All leadership states</option>
          <option value="has_leader">Has Project Leader</option>
          <option value="unassigned">Unassigned Leader</option>
          <option value="led_by_me">Led by Me</option>
        </select>
      </div>

      <div className="st-project-toolbar__field">
        <label
          htmlFor="project-sort-select"
          className="st-project-toolbar__label"
        >
          Sort By
        </label>
        <select
          id="project-sort-select"
          className="st-project-toolbar__select"
          value={sortBy}
          onChange={(event) => onSortChange(event.target.value)}
        >
          <option value="name_asc">Name (A to Z)</option>
          <option value="name_desc">Name (Z to A)</option>
          <option value="progress_desc">Progress (High to Low)</option>
          <option value="overdue_desc">Overdue Tasks (High to Low)</option>
          <option value="updated_desc">Recently Updated</option>
        </select>
      </div>

      <div className="st-project-toolbar__actions">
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

export default ProjectToolbar;
