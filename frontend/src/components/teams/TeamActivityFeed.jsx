import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import AuthAlert from '../auth/AuthAlert.jsx';
import FormField from '../auth/FormField.jsx';
import Badge from '../Badge.jsx';
import Button from '../Button.jsx';
import EmptyState from '../EmptyState.jsx';
import Icon from '../Icon.jsx';
import SectionCard from '../SectionCard.jsx';
import { listTeamActivity } from '../../services/teamService.js';
import {
  ACTIVITY_CATEGORY_OPTIONS,
  ACTIVITY_PAGE_LIMIT,
  collectAvailableActorOptions,
  collectDiscoveredProjectOptions,
  extractSafeActivityMetadataChips,
  fetchTeamActivityPage,
  formatActivityTimestamp,
  formatActorDisplay,
  getActivityCategoryBadge,
  mergeUniqueActivities,
  validateAndBuildActivityParams,
} from '../../utils/teamActivityHelpers.js';
import './TeamActivityFeed.css';

const INITIAL_FILTERS = Object.freeze({
  category: 'all',
  projectId: '',
  actorUserId: '',
  fromDate: '',
  toDate: '',
});

function TeamActivityFeed({ team, members = [], capabilities, onSessionRequired }) {
  const [draftFilters, setDraftFilters] = useState(INITIAL_FILTERS);
  const [appliedFilters, setAppliedFilters] = useState(INITIAL_FILTERS);
  const [filterErrors, setFilterErrors] = useState({});

  const [activities, setActivities] = useState([]);
  const [pagination, setPagination] = useState({
    limit: ACTIVITY_PAGE_LIMIT,
    hasMore: false,
    nextCursor: null,
  });
  const [loadStatus, setLoadStatus] = useState('loading');
  const [loadError, setLoadError] = useState(null);
  const [isLoadingMore, setIsLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(null);

  const latestRequestIdRef = useRef(0);
  const loadMoreLockRef = useRef(false);

  const canView = Boolean(capabilities?.canViewActivity);
  const teamId = team?.id;
  const teamTimezone = team?.timezone || 'UTC';

  const runFirstPageFetch = useCallback(
    async (filterSource) => {
      if (!teamId || !canView) {
        return;
      }

      const validated = validateAndBuildActivityParams(filterSource);
      if (!validated.ok) {
        setFilterErrors(validated.errors);
        return;
      }

      setFilterErrors({});
      const nextRequestId = latestRequestIdRef.current + 1;
      latestRequestIdRef.current = nextRequestId;
      loadMoreLockRef.current = false;

      setLoadStatus('loading');
      setLoadError(null);
      setLoadMoreError(null);
      setIsLoadingMore(false);
      setActivities([]);
      setPagination({
        limit: ACTIVITY_PAGE_LIMIT,
        hasMore: false,
        nextCursor: null,
      });

      const result = await fetchTeamActivityPage({
        teamId,
        params: validated.params,
        cursor: null,
        requestId: nextRequestId,
        latestRequestRef: latestRequestIdRef,
        inFlightRef: null,
        listTeamActivityFn: listTeamActivity,
      });

      if (result.stale) {
        return;
      }

      if (!result.ok) {
        setLoadStatus('error');
        setLoadError(result.error);
        if (result.error?.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setActivities(mergeUniqueActivities([], result.activities));
      setPagination(result.pagination);
      setLoadStatus('ready');
    },
    [teamId, canView, onSessionRequired],
  );

  useEffect(() => {
    if (!teamId || !canView) {
      return undefined;
    }

    let ignore = false;
    const nextRequestId = latestRequestIdRef.current + 1;
    latestRequestIdRef.current = nextRequestId;

    const validated = validateAndBuildActivityParams(INITIAL_FILTERS);

    fetchTeamActivityPage({
      teamId,
      params: validated.params,
      cursor: null,
      requestId: nextRequestId,
      latestRequestRef: latestRequestIdRef,
      inFlightRef: null,
      listTeamActivityFn: listTeamActivity,
    }).then((result) => {
      if (ignore || result.stale) {
        return;
      }

      if (!result.ok) {
        setLoadStatus('error');
        setLoadError(result.error);
        if (result.error?.requiresSessionRefresh && onSessionRequired) {
          onSessionRequired();
        }
        return;
      }

      setActivities(mergeUniqueActivities([], result.activities));
      setPagination(result.pagination);
      setLoadStatus('ready');
    });

    return () => {
      ignore = true;
    };
  }, [teamId, canView, onSessionRequired]);

  const handleLoadMore = async () => {
    if (!pagination.hasMore || !pagination.nextCursor || loadStatus === 'loading') {
      return;
    }

    const validated = validateAndBuildActivityParams(appliedFilters);
    if (!validated.ok) {
      return;
    }

    const activeRequestId = latestRequestIdRef.current;
    setLoadMoreError(null);

    const result = await fetchTeamActivityPage({
      teamId,
      params: validated.params,
      cursor: pagination.nextCursor,
      requestId: activeRequestId,
      latestRequestRef: {
        get current() {
          return latestRequestIdRef.current;
        },
      },
      inFlightRef: {
        get current() {
          return loadMoreLockRef.current;
        },
        set current(val) {
          loadMoreLockRef.current = val;
          setIsLoadingMore(val);
        },
      },
      listTeamActivityFn: listTeamActivity,
    });

    if (result.ignoredDuplicate || result.stale) {
      return;
    }

    if (!result.ok) {
      setLoadMoreError(result.error);
      if (result.error?.requiresSessionRefresh && onSessionRequired) {
        onSessionRequired();
      }
      return;
    }

    setActivities((prev) => mergeUniqueActivities(prev, result.activities));
    setPagination(result.pagination);
  };

  const handleApplyFilters = async (event) => {
    event.preventDefault();
    const validated = validateAndBuildActivityParams(draftFilters);
    if (!validated.ok) {
      setFilterErrors(validated.errors);
      return;
    }
    setAppliedFilters(draftFilters);
    await runFirstPageFetch(draftFilters);
  };

  const handleClearFilters = async () => {
    setDraftFilters(INITIAL_FILTERS);
    setAppliedFilters(INITIAL_FILTERS);
    setFilterErrors({});
    await runFirstPageFetch(INITIAL_FILTERS);
  };

  const handleRefresh = async () => {
    await runFirstPageFetch(appliedFilters);
  };

  const actorOptions = useMemo(
    () => collectAvailableActorOptions(members, activities),
    [members, activities],
  );

  const discoveredProjects = useMemo(
    () => collectDiscoveredProjectOptions(activities),
    [activities],
  );

  const hasActiveFilters = Boolean(
    appliedFilters.category !== 'all' ||
      appliedFilters.projectId.trim() ||
      appliedFilters.actorUserId.trim() ||
      appliedFilters.fromDate.trim() ||
      appliedFilters.toDate.trim(),
  );

  if (!canView) {
    return (
      <SectionCard
        title="Team Activity Feed"
        subtitle="Chronological team audit and membership timeline"
        action={<Icon name="clock" size={18} />}
      >
        <AuthAlert variant="amber" title="Activity Feed Unavailable">
          <p>
            Team activity cannot be queried while this team is archived or your
            membership is inactive.
          </p>
        </AuthAlert>
      </SectionCard>
    );
  }

  return (
    <div className="st-activity-feed">
      <AuthAlert variant="blue" title="Activity Visibility Scope">
        <p>
          {capabilities?.isOwner || capabilities?.isTeamLeader
            ? 'Team Owner / Team Leader visibility: this feed shows all recorded team-wide and team-project activity.'
            : 'Project visibility: this feed shows team-wide activity and project activity only where you hold active project membership.'}
        </p>
      </AuthAlert>

      <SectionCard
        title="Team Activity Feed"
        subtitle="Recorded membership, delegation, project membership, and collaborative task events"
        action={
          <div className="st-activity-feed__header-actions">
            {hasActiveFilters ? (
              <Badge variant="blue">Filters Active</Badge>
            ) : null}
            <Button
              variant="secondary"
              size="sm"
              disabled={loadStatus === 'loading' || isLoadingMore}
              onClick={handleRefresh}
            >
              {loadStatus === 'loading' ? 'Refreshing...' : 'Refresh'}
            </Button>
          </div>
        }
      >
        <form
          className="st-activity-feed__filters"
          onSubmit={handleApplyFilters}
          noValidate
          aria-label="Filter team activity"
        >
          <div className="st-activity-feed__filter-grid">
            <FormField
              id="activity-filter-category"
              label="Category"
              error={filterErrors.category}
            >
              <select
                id="activity-filter-category"
                className="st-activity-feed__control"
                value={draftFilters.category}
                onChange={(event) =>
                  setDraftFilters((prev) => ({
                    ...prev,
                    category: event.target.value,
                  }))
                }
              >
                {ACTIVITY_CATEGORY_OPTIONS.map((opt) => (
                  <option key={opt.value} value={opt.value}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </FormField>

            <FormField
              id="activity-filter-actor"
              label="Actor"
              error={filterErrors.actorUserId}
            >
              <select
                id="activity-filter-actor"
                className="st-activity-feed__control"
                value={draftFilters.actorUserId}
                onChange={(event) =>
                  setDraftFilters((prev) => ({
                    ...prev,
                    actorUserId: event.target.value,
                  }))
                }
              >
                <option value="">All Members</option>
                {actorOptions.map((opt) => (
                  <option key={opt.userId} value={opt.userId}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </FormField>

            <FormField
              id="activity-filter-project"
              label="Project ID (Optional)"
              hint={
                discoveredProjects.length > 0
                  ? 'Select a discovered project or enter a numeric Project ID.'
                  : 'Numeric Project ID (project directory lists are not loaded here).'
              }
              error={filterErrors.projectId}
            >
              <input
                id="activity-filter-project"
                type="text"
                inputMode="numeric"
                list="activity-discovered-projects"
                className="st-activity-feed__control st-activity-feed__control--mono"
                value={draftFilters.projectId}
                placeholder="Any project"
                onChange={(event) =>
                  setDraftFilters((prev) => ({
                    ...prev,
                    projectId: event.target.value,
                  }))
                }
              />
              {discoveredProjects.length > 0 ? (
                <datalist id="activity-discovered-projects">
                  {discoveredProjects.map((p) => (
                    <option key={p.projectId} value={String(p.projectId)}>
                      {p.label}
                    </option>
                  ))}
                </datalist>
              ) : null}
            </FormField>

            <FormField
              id="activity-filter-from"
              label="From Date"
              error={filterErrors.fromDate}
            >
              <input
                id="activity-filter-from"
                type="date"
                className="st-activity-feed__control"
                value={draftFilters.fromDate}
                onChange={(event) =>
                  setDraftFilters((prev) => ({
                    ...prev,
                    fromDate: event.target.value,
                  }))
                }
              />
            </FormField>

            <FormField
              id="activity-filter-to"
              label="To Date"
              error={filterErrors.toDate}
            >
              <input
                id="activity-filter-to"
                type="date"
                className="st-activity-feed__control"
                value={draftFilters.toDate}
                onChange={(event) =>
                  setDraftFilters((prev) => ({
                    ...prev,
                    toDate: event.target.value,
                  }))
                }
              />
            </FormField>
          </div>

          <div className="st-activity-feed__filter-actions">
            <Button
              type="submit"
              variant="primary"
              size="sm"
              disabled={loadStatus === 'loading'}
            >
              Apply Filters
            </Button>
            <Button
              variant="secondary"
              size="sm"
              disabled={loadStatus === 'loading'}
              onClick={handleClearFilters}
            >
              Clear Filters
            </Button>
          </div>
        </form>

        {loadStatus === 'loading' ? (
          <div className="st-activity-feed__status" role="status" aria-live="polite">
            Loading team activity...
          </div>
        ) : loadStatus === 'error' ? (
          <div className="st-activity-feed__error">
            <AuthAlert
              variant={loadError?.variant || 'red'}
              title="Unable to Load Team Activity"
            >
              <p>{loadError?.message || 'Unable to load activity feed.'}</p>
            </AuthAlert>
            <div>
              <Button variant="secondary" size="sm" onClick={handleRefresh}>
                Retry
              </Button>
            </div>
          </div>
        ) : activities.length === 0 ? (
          <EmptyState
            icon="clock"
            title="No recorded team activity"
            description={
              hasActiveFilters
                ? 'No recorded activity matches your selected filters.'
                : 'No team activity events have been recorded yet.'
            }
          />
        ) : (
          <div className="st-activity-feed__content">
            <ol className="st-activity-feed__timeline">
              {activities.map((activity) => {
                const catBadge = getActivityCategoryBadge(activity.category);
                const actorText = formatActorDisplay(activity.actor);
                const chips = extractSafeActivityMetadataChips(activity);

                return (
                  <li key={activity.id} className="st-activity-item">
                    <div className="st-activity-item__top">
                      <div className="st-activity-item__badges">
                        <Badge variant={catBadge.variant}>{catBadge.label}</Badge>
                        {activity.eventType ? (
                          <span className="st-activity-item__event-type">
                            {activity.eventType}
                          </span>
                        ) : null}
                      </div>
                      <time
                        className="st-activity-item__time"
                        dateTime={activity.occurredAt || undefined}
                      >
                        {formatActivityTimestamp(
                          activity.occurredAt,
                          teamTimezone,
                        )}
                      </time>
                    </div>

                    <p className="st-activity-item__summary">
                      {activity.summary}
                    </p>

                    <div className="st-activity-item__meta">
                      {actorText ? <span>Actor: {actorText}</span> : null}
                      {chips.map((chip) => (
                        <span key={chip} className="st-activity-item__chip">
                          {chip}
                        </span>
                      ))}
                    </div>
                  </li>
                );
              })}
            </ol>

            {loadMoreError ? (
              <AuthAlert
                variant={loadMoreError.variant || 'red'}
                title="Could Not Load More Activity"
              >
                <p>{loadMoreError.message}</p>
              </AuthAlert>
            ) : null}

            <div className="st-activity-feed__pagination">
              {pagination.hasMore ? (
                <Button
                  variant="secondary"
                  size="sm"
                  disabled={isLoadingMore || !pagination.nextCursor}
                  aria-busy={isLoadingMore}
                  onClick={handleLoadMore}
                >
                  {isLoadingMore ? 'Loading more...' : 'Load More Activity'}
                </Button>
              ) : (
                <span className="st-activity-feed__end">
                  End of recorded activity
                </span>
              )}
            </div>
          </div>
        )}
      </SectionCard>
    </div>
  );
}

export default TeamActivityFeed;
