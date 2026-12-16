import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router';
import AuthAlert from '../components/auth/AuthAlert.jsx';
import Badge from '../components/Badge.jsx';
import Button from '../components/Button.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import StatCard from '../components/StatCard.jsx';
import { useAuth } from '../hooks/useAuth.js';
import { listSoloTasks } from '../services/soloTaskService.js';
import { CORE_DASHBOARD_MODULES } from '../utils/navigationConfig.js';
import { computeTaskWorkspaceMetrics } from '../utils/taskMetrics.js';
import {
  getLocalTodayDateString,
  isTaskOverdue,
  TASK_STATUSES,
} from '../utils/taskPermissions.js';
import './DashboardPage.css';

const STATUS_BADGES = {
  [TASK_STATUSES.PENDING]: { label: 'Pending', variant: 'amber' },
  [TASK_STATUSES.IN_PROGRESS]: { label: 'In Progress', variant: 'blue' },
  [TASK_STATUSES.COMPLETED]: { label: 'Completed', variant: 'green' },
};

const PRIORITY_LABELS = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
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

function DashboardPage() {
  const { refreshSession } = useAuth();
  const [soloTasks, setSoloTasks] = useState([]);
  const [loadStatus, setLoadStatus] = useState('loading');
  const [loadError, setLoadError] = useState('');
  const [isRetrying, setIsRetrying] = useState(false);

  const isMountedRef = useRef(true);
  const loadRequestIdRef = useRef(0);
  const isFetchingRef = useRef(false);

  const applyDashboardResult = useCallback(
    (res, requestId) => {
      if (!isMountedRef.current || loadRequestIdRef.current !== requestId) {
        return { ok: false, stale: true };
      }

      isFetchingRef.current = false;
      setIsRetrying(false);

      if (res?.ok) {
        setSoloTasks(Array.isArray(res.data?.tasks) ? res.data.tasks : []);
        setLoadStatus('ready');
        setLoadError('');
        return res;
      }

      setLoadStatus('error');
      setLoadError(
        res?.message ||
          'Unable to load live Solo Workspace summary right now.',
      );
      if (res?.status === 401) {
        refreshSession();
      }
      return res || { ok: false };
    },
    [refreshSession],
  );

  const loadDashboardData = useCallback(async () => {
    if (isFetchingRef.current) {
      return { ok: false, ignored: true };
    }

    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    isFetchingRef.current = true;
    setIsRetrying(true);
    setLoadStatus('loading');
    setLoadError('');

    try {
      const res = await listSoloTasks();
      return applyDashboardResult(res, requestId);
    } catch (err) {
      return applyDashboardResult(
        {
          ok: false,
          message:
            err?.message ||
            'Unable to load live Solo Workspace summary right now.',
        },
        requestId,
      );
    }
  }, [applyDashboardResult]);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      loadRequestIdRef.current += 1;
      isFetchingRef.current = false;
    };
  }, []);

  useEffect(() => {
    let ignore = false;
    const requestId = loadRequestIdRef.current + 1;
    loadRequestIdRef.current = requestId;
    isFetchingRef.current = true;

    listSoloTasks()
      .then((res) => {
        if (ignore) return;
        applyDashboardResult(res, requestId);
      })
      .catch((err) => {
        if (ignore) return;
        applyDashboardResult(
          {
            ok: false,
            message:
              err?.message ||
              'Unable to load live Solo Workspace summary right now.',
          },
          requestId,
        );
      });

    return () => {
      ignore = true;
      loadRequestIdRef.current += 1;
      isFetchingRef.current = false;
    };
  }, [applyDashboardResult]);

  const handleRetry = useCallback(() => loadDashboardData(), [loadDashboardData]);

  const todayDate = getLocalTodayDateString();
  const soloMetrics = useMemo(
    () =>
      computeTaskWorkspaceMetrics({
        soloTasks,
        todayDate,
      }).solo,
    [soloTasks, todayDate],
  );

  const recentTasks = useMemo(() => soloTasks.slice(0, 5), [soloTasks]);
  const isReady = loadStatus === 'ready';

  return (
    <div className="st-dashboard">
      <div className="st-dashboard__header">
        <div>
          <h1 className="st-dashboard__title">Workspace Overview</h1>
          <p className="st-dashboard__subtitle">
            Live Solo Workspace summary and gradual activation status across
            SmartTask modules.
          </p>
        </div>
        <Badge variant="green" dot>
          My Tasks Live
        </Badge>
      </div>

      <div className="st-dashboard__notice" role="status">
        <span className="st-dashboard__notice-icon" aria-hidden="true">
          <Icon name="info" size={16} />
        </span>
        <div>
          <strong>Partial Deployment Rollout:</strong>{' '}
          <strong>My Tasks</strong> and <strong>Teams</strong> are active and
          persisted to your SmartTask account. <strong>Projects</strong>,{' '}
          <strong>Calendar</strong>, and <strong>Chat</strong> are{' '}
          <strong>Coming Soon</strong>, and <strong>AI Deadline Risk</strong>{' '}
          is <strong>Under Development</strong>. Unavailable modules never
          display simulated tasks, analytics, or predictions.
        </div>
      </div>

      <section
        className="st-dashboard__kpi-grid"
        aria-label="Live Solo Workspace summary metrics"
      >
        <StatCard
          label="My Solo Tasks"
          value={isReady ? soloMetrics.total : '—'}
          caption={
            loadStatus === 'loading'
              ? 'Loading live workspace...'
              : loadStatus === 'error'
                ? 'Live count unavailable'
                : 'Personal tasks saved in account'
          }
          status="blue"
          icon="tasks"
        />
        <StatCard
          label="In Progress"
          value={isReady ? soloMetrics.inProgress : '—'}
          caption="Active personal tasks underway"
          status="blue"
          icon="clock"
        />
        <StatCard
          label="Completed"
          value={isReady ? soloMetrics.completed : '—'}
          caption="Completed personal tasks"
          status="green"
          icon="check"
        />
        <StatCard
          label="Overdue"
          value={isReady ? soloMetrics.overdue : '—'}
          caption="Uncompleted tasks past due date"
          status="red"
          icon="risk"
        />
      </section>

      <div className="st-dashboard__main-grid">
        <SectionCard
          title="System Modules"
          subtitle="All planned SmartTask capabilities with current availability status"
          action={<Badge variant="blue">6 Core Modules</Badge>}
        >
          <div className="st-modules-grid">
            {CORE_DASHBOARD_MODULES.map((mod) => {
              const isLive = mod.availabilityStatus === 'live';
              return (
                <article
                  key={mod.id}
                  className={`st-module-card ${
                    isLive ? 'st-module-card--live' : 'st-module-card--planned'
                  }`}
                >
                  <div className="st-module-card__top">
                    <div className="st-module-card__title-wrap">
                      <span
                        className={`st-module-card__icon ${
                          isLive ? 'st-module-card__icon--live' : ''
                        }`}
                        aria-hidden="true"
                      >
                        <Icon name={mod.icon} size={17} />
                      </span>
                      <h2 className="st-module-card__title">{mod.title}</h2>
                    </div>
                    <Badge variant={mod.badgeVariant || 'neutral'} dot>
                      {isLive ? 'Live' : mod.badgeText}
                    </Badge>
                  </div>

                  <p className="st-module-card__summary">
                    {mod.dashboardSummary || mod.summary}
                  </p>

                  <div className="st-module-card__foot">
                    <Link
                      to={mod.path}
                      className={`st-module-card__link ${
                        isLive ? 'st-module-card__link--primary' : ''
                      }`}
                    >
                      {mod.actionLabel || (isLive ? 'Open Module' : 'View Status')}
                    </Link>
                  </div>
                </article>
              );
            })}
          </div>
        </SectionCard>

        <div className="st-dashboard__side-stack">
          <SectionCard
            title="Recent Solo Tasks"
            subtitle="Live tasks from your personal workspace"
            action={
              <Link to="/tasks" className="st-dashboard__section-link">
                Open My Tasks
              </Link>
            }
          >
            {loadStatus === 'loading' ? (
              <div className="st-dashboard__status-block">
                <p
                  className="st-dashboard__empty-note"
                  role="status"
                  aria-live="polite"
                >
                  Loading your live Solo Workspace tasks...
                </p>
                {isRetrying ? (
                  <div className="st-dashboard__error-actions">
                    <Button
                      type="button"
                      variant="secondary"
                      size="sm"
                      disabled
                    >
                      Retry
                    </Button>
                  </div>
                ) : null}
              </div>
            ) : loadStatus === 'error' ? (
              <div className="st-dashboard__error-state">
                <AuthAlert
                  variant="red"
                  role="alert"
                  title="Unable to load Solo Workspace"
                >
                  <p>{loadError}</p>
                </AuthAlert>
                <div className="st-dashboard__error-actions">
                  <Button
                    type="button"
                    variant="secondary"
                    size="sm"
                    onClick={handleRetry}
                    disabled={loadStatus === 'loading'}
                  >
                    Retry
                  </Button>
                </div>
              </div>
            ) : recentTasks.length === 0 ? (
              <div className="st-dashboard__empty-state">
                <p className="st-dashboard__empty-note">
                  No personal tasks created yet.
                </p>
                <Link to="/tasks" className="st-dashboard__section-link">
                  Create your first task
                </Link>
              </div>
            ) : (
              <ul className="st-deadline-list">
                {recentTasks.map((task) => {
                  const statusMeta =
                    STATUS_BADGES[task.status] ||
                    STATUS_BADGES[TASK_STATUSES.PENDING];
                  const overdue = isTaskOverdue(task, todayDate);
                  return (
                    <li key={task.id} className="st-deadline-item">
                      <div>
                        <div className="st-deadline-item__title">
                          {task.title}
                        </div>
                        <div className="st-deadline-item__meta">
                          {formatDueDate(task.dueDate)} · Task Priority:{' '}
                          {PRIORITY_LABELS[task.priority] || 'Medium'}
                        </div>
                      </div>
                      <div className="st-dashboard__task-badges">
                        <Badge variant={statusMeta.variant} dot>
                          {statusMeta.label}
                        </Badge>
                        {overdue ? <Badge variant="red">Overdue</Badge> : null}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </SectionCard>

          <SectionCard
            title="Gradual Feature Activation"
            subtitle="Current deployment status"
            action={<Icon name="shield" size={16} />}
          >
            <ul className="st-availability-list">
              <li className="st-availability-item">
                <span>My Tasks (Solo Workspace)</span>
                <Badge variant="green" dot>
                  Live
                </Badge>
              </li>
              <li className="st-availability-item">
                <span>Teams (Workspaces &amp; Activity)</span>
                <Badge variant="green" dot>
                  Live
                </Badge>
              </li>
              <li className="st-availability-item">
                <span>Projects, Calendar, Chat</span>
                <Badge variant="neutral">Coming Soon</Badge>
              </li>
              <li className="st-availability-item">
                <span>AI Deadline Risk</span>
                <Badge variant="amber">Under Development</Badge>
              </li>
            </ul>
            <p className="st-workload-note">
              Projects, scheduling, chat, and ML predictions will activate only
              after backend API and evaluation readiness checks complete.
            </p>
          </SectionCard>
        </div>
      </div>
    </div>
  );
}

export default DashboardPage;
