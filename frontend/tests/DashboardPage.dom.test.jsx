import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router';

import DashboardPage from '../src/pages/DashboardPage.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import * as soloTaskService from '../src/services/soloTaskService.js';

vi.mock('../src/services/soloTaskService.js', () => ({
  listSoloTasks: vi.fn(),
}));

const SAMPLE_TASKS = [
  {
    id: 1,
    title: 'Finalize sprint planning',
    status: 'in_progress',
    priority: 'high',
    dueDate: '2026-12-20',
  },
  {
    id: 2,
    title: 'Submit weekly report',
    status: 'completed',
    priority: 'medium',
    dueDate: '2026-12-10',
  },
  {
    id: 3,
    title: 'Review backlog items',
    status: 'pending',
    priority: 'low',
    dueDate: '2000-01-01',
  },
];

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function buildAuthValue(refreshSession = vi.fn()) {
  return {
    authStatus: 'authenticated',
    user: {
      id: 1,
      username: 'solo_user',
      displayName: 'Solo User',
      email: 'solo@example.test',
      timezone: 'Asia/Manila',
      accountRole: 'standard_user',
    },
    needsOnboarding: false,
    authError: '',
    refreshSession,
    confirmSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };
}

function renderDashboardPage({ refreshSession = vi.fn() } = {}) {
  return render(
    <AuthContext.Provider value={buildAuthValue(refreshSession)}>
      <MemoryRouter initialEntries={['/dashboard']}>
        <Routes>
          <Route path="/dashboard" element={<DashboardPage />} />
          <Route path="/tasks" element={<div>Tasks Route</div>} />
        </Routes>
      </MemoryRouter>
    </AuthContext.Provider>,
  );
}

describe('DashboardPage Retry & Accessibility', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it('announces loading politely and renders live Solo Workspace metrics and tasks', async () => {
    const deferred = createDeferred();
    soloTaskService.listSoloTasks.mockReturnValueOnce(deferred.promise);

    renderDashboardPage();

    const loadingNote = screen.getByText(/Loading your live Solo Workspace tasks\.\.\./i);
    expect(loadingNote.getAttribute('role')).toBe('status');
    expect(loadingNote.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByText('Loading live workspace...')).toBeTruthy();

    await act(async () => {
      deferred.resolve({ ok: true, data: { tasks: SAMPLE_TASKS } });
    });

    expect(await screen.findByText('Finalize sprint planning')).toBeTruthy();
    expect(screen.getByText('Submit weekly report')).toBeTruthy();
    expect(screen.getByText('Review backlog items')).toBeTruthy();
    expect(screen.getByText('Personal tasks saved in account')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^retry$/i })).toBeNull();
  });

  it('shows an accessible alert on error, disables Retry while loading, and restores live data on success', async () => {
    const user = userEvent.setup();
    const retryDeferred = createDeferred();

    soloTaskService.listSoloTasks
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        message: 'Solo Tasks service is currently unavailable. Please try again shortly.',
      })
      .mockReturnValueOnce(retryDeferred.promise);

    renderDashboardPage();

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Solo Tasks service is currently unavailable.');
    expect(screen.getByText('Live count unavailable')).toBeTruthy();
    expect(screen.getAllByText('—')).toHaveLength(4);

    const retryButton = screen.getByRole('button', { name: /^retry$/i });
    expect(retryButton.disabled).toBe(false);

    await user.click(retryButton);

    expect(soloTaskService.listSoloTasks).toHaveBeenCalledTimes(2);
    const loadingNote = screen.getByText(/Loading your live Solo Workspace tasks\.\.\./i);
    expect(loadingNote.getAttribute('role')).toBe('status');
    expect(loadingNote.getAttribute('aria-live')).toBe('polite');
    expect(screen.getByRole('button', { name: /^retry$/i }).disabled).toBe(true);

    await act(async () => {
      retryDeferred.resolve({ ok: true, data: { tasks: SAMPLE_TASKS } });
    });

    expect(await screen.findByText('Finalize sprint planning')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByText('Personal tasks saved in account')).toBeTruthy();
    expect(screen.queryByText(/retry succeeded|successfully retried/i)).toBeNull();
  });

  it('prevents duplicate concurrent requests when Retry is triggered multiple times synchronously', async () => {
    const retryDeferred = createDeferred();

    soloTaskService.listSoloTasks
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        message: 'Temporary outage.',
      })
      .mockReturnValueOnce(retryDeferred.promise);

    renderDashboardPage();

    const retryButton = await screen.findByRole('button', { name: /^retry$/i });

    act(() => {
      retryButton.click();
      retryButton.click();
    });

    expect(soloTaskService.listSoloTasks).toHaveBeenCalledTimes(2);
    expect(screen.getByRole('button', { name: /^retry$/i }).disabled).toBe(true);

    await act(async () => {
      retryDeferred.resolve({ ok: true, data: { tasks: SAMPLE_TASKS } });
    });

    expect(await screen.findByText('Finalize sprint planning')).toBeTruthy();
  });

  it('ignores stale out-of-order responses when a newer request supersedes an older pending request', async () => {
    const firstDeferred = createDeferred();
    const secondDeferred = createDeferred();
    const firstRefreshSession = vi.fn();
    const secondRefreshSession = vi.fn();

    soloTaskService.listSoloTasks
      .mockReturnValueOnce(firstDeferred.promise)
      .mockReturnValueOnce(secondDeferred.promise);

    const { rerender } = render(
      <AuthContext.Provider value={buildAuthValue(firstRefreshSession)}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route path="/dashboard" element={<DashboardPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    rerender(
      <AuthContext.Provider value={buildAuthValue(secondRefreshSession)}>
        <MemoryRouter initialEntries={['/dashboard']}>
          <Routes>
            <Route path="/dashboard" element={<DashboardPage />} />
          </Routes>
        </MemoryRouter>
      </AuthContext.Provider>,
    );

    expect(soloTaskService.listSoloTasks).toHaveBeenCalledTimes(2);

    await act(async () => {
      secondDeferred.resolve({
        ok: true,
        data: {
          tasks: [
            {
              id: 20,
              title: 'Fresh current task',
              status: 'pending',
              priority: 'high',
              dueDate: '2026-12-22',
            },
          ],
        },
      });
    });

    expect(await screen.findByText('Fresh current task')).toBeTruthy();

    await act(async () => {
      firstDeferred.resolve({
        ok: false,
        status: 401,
        message: 'Stale unauthorized response',
      });
    });

    expect(screen.getByText('Fresh current task')).toBeTruthy();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(firstRefreshSession).not.toHaveBeenCalled();
    expect(secondRefreshSession).not.toHaveBeenCalled();
  });

  it('ignores pending 200 and 401 responses after unmount without calling refreshSession', async () => {
    const refreshAfter200Unmount = vi.fn();
    const pending200 = createDeferred();
    soloTaskService.listSoloTasks.mockReturnValueOnce(pending200.promise);

    const view1 = renderDashboardPage({ refreshSession: refreshAfter200Unmount });
    view1.unmount();

    await act(async () => {
      pending200.resolve({ ok: true, data: { tasks: SAMPLE_TASKS } });
    });
    expect(refreshAfter200Unmount).not.toHaveBeenCalled();

    const refreshAfter401Unmount = vi.fn();
    const retry401Deferred = createDeferred();
    soloTaskService.listSoloTasks
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        message: 'Initial failure.',
      })
      .mockReturnValueOnce(retry401Deferred.promise);

    const view2 = renderDashboardPage({ refreshSession: refreshAfter401Unmount });
    const retryButton = await screen.findByRole('button', { name: /^retry$/i });

    act(() => {
      retryButton.click();
    });
    view2.unmount();

    await act(async () => {
      retry401Deferred.resolve({
        ok: false,
        status: 401,
        message: 'Session expired.',
      });
    });

    expect(refreshAfter401Unmount).not.toHaveBeenCalled();
  });

  it('triggers refreshSession when mounted load fails with 401', async () => {
    const refreshSession = vi.fn();
    soloTaskService.listSoloTasks.mockResolvedValueOnce({
      ok: false,
      status: 401,
      message: 'Authentication required.',
    });

    renderDashboardPage({ refreshSession });

    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Authentication required.');
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it('renders the empty Solo Workspace state and Create your first task link when tasks are empty', async () => {
    soloTaskService.listSoloTasks.mockResolvedValueOnce({
      ok: true,
      data: { tasks: [] },
    });

    renderDashboardPage();

    expect(await screen.findByText('No personal tasks created yet.')).toBeTruthy();
    const createLink = screen.getByRole('link', { name: 'Create your first task' });
    expect(createLink.getAttribute('href')).toBe('/tasks');
    expect(screen.getAllByText('0')).toHaveLength(4);
  });
});
