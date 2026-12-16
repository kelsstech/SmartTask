import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';

import MyTasksPage from '../src/pages/MyTasksPage.jsx';
import { AuthContext } from '../src/contexts/authContext.js';
import { PreviewWorkspaceProvider } from '../src/contexts/PreviewWorkspaceContext.jsx';
import * as soloTaskService from '../src/services/soloTaskService.js';

vi.mock('../src/services/soloTaskService.js', () => ({
  listSoloTasks: vi.fn(),
  getSoloTask: vi.fn(),
  createSoloTask: vi.fn(),
  updateSoloTask: vi.fn(),
  updateSoloTaskProgress: vi.fn(),
  completeSoloTask: vi.fn(),
  reopenSoloTask: vi.fn(),
  archiveSoloTask: vi.fn(),
}));

const SOLO_USER = {
  id: 1,
  username: 'solo_user',
  displayName: 'Solo User',
  email: 'solo@example.test',
  timezone: 'UTC',
  accountRole: 'standard_user',
};

const ACTIVE_SOLO_TASK = {
  id: 101,
  scopeType: 'solo',
  title: 'Draft capstone architecture',
  description: 'Initial Solo task description',
  status: 'in_progress',
  priority: 'medium',
  dueDate: '2026-12-20',
  progress: 40,
  isArchived: false,
  updatedAt: '2026-12-15T10:00:00.000Z',
  completionHistory: [],
  reopenHistory: [],
};

const COMPLETED_SOLO_TASK = {
  id: 102,
  scopeType: 'solo',
  title: 'Finalize schema migration',
  description: 'Completed Solo task',
  status: 'completed',
  priority: 'high',
  dueDate: '2026-12-18',
  progress: 100,
  isArchived: false,
  updatedAt: '2026-12-15T11:00:00.000Z',
  completionHistory: [
    {
      completedByName: 'Solo User',
      completedAt: '2026-12-15T11:00:00.000Z',
    },
  ],
  reopenHistory: [],
};

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function renderMyTasksPage({ refreshSession = vi.fn() } = {}) {
  const authValue = {
    authStatus: 'authenticated',
    user: SOLO_USER,
    needsOnboarding: false,
    authError: '',
    refreshSession,
    confirmSession: vi.fn(),
    login: vi.fn(),
    logout: vi.fn(),
  };

  return render(
    <AuthContext.Provider value={authValue}>
      <PreviewWorkspaceProvider>
        <MemoryRouter initialEntries={['/tasks']}>
          <MyTasksPage />
        </MemoryRouter>
      </PreviewWorkspaceProvider>
    </AuthContext.Provider>,
  );
}

describe('MyTasksPage Synchronous Solo Task Mutation Locks', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('prevents duplicate createSoloTask requests on rapid double-submissions', async () => {
    const user = userEvent.setup();
    const deferredCreate = createDeferred();
    const createdTask = {
      ...ACTIVE_SOLO_TASK,
      id: 201,
      title: 'Write synchronous lock tests',
      status: 'pending',
      progress: 0,
    };

    soloTaskService.listSoloTasks.mockResolvedValueOnce({
      ok: true,
      data: { workspace: { id: 1 }, tasks: [] },
    });
    soloTaskService.createSoloTask.mockReturnValueOnce(deferredCreate.promise);

    renderMyTasksPage();

    const newBtn = await screen.findByRole('button', {
      name: 'New Personal Task',
    });
    await user.click(newBtn);

    const titleInput = screen.getByLabelText(/Task Title/i);
    await user.type(titleInput, 'Write synchronous lock tests');

    const form = document.getElementById('st-task-form');
    // Fire two synchronous submits in the same tick before React disables the submit button
    fireEvent.submit(form);
    fireEvent.submit(form);

    expect(soloTaskService.createSoloTask).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole('button', { name: 'Creating...' }).disabled,
    ).toBe(true);

    deferredCreate.resolve({ ok: true, data: { task: createdTask } });

    expect(
      await screen.findByText(/Personal Task Created \(#201\)/i),
    ).toBeTruthy();
    expect(soloTaskService.createSoloTask).toHaveBeenCalledTimes(1);
    expect(
      screen.getAllByText('Write synchronous lock tests').length,
    ).toBeGreaterThan(0);
  });

  it('prevents duplicate completeSoloTask requests on rapid completion triggers', async () => {
    const user = userEvent.setup();
    const deferredComplete = createDeferred();

    soloTaskService.listSoloTasks.mockResolvedValueOnce({
      ok: true,
      data: { workspace: { id: 1 }, tasks: [ACTIVE_SOLO_TASK] },
    });
    soloTaskService.completeSoloTask.mockReturnValueOnce(
      deferredComplete.promise,
    );

    renderMyTasksPage();

    const openButtons = await screen.findAllByRole('button', {
      name: 'Open Details',
    });
    await user.click(openButtons[0]);

    const completeBtn = screen.getByRole('button', {
      name: 'Mark Complete (100%)',
    });

    // Two synchronous clicks in the same tick must only trigger completeSoloTask once
    fireEvent.click(completeBtn);
    fireEvent.click(completeBtn);

    expect(soloTaskService.completeSoloTask).toHaveBeenCalledTimes(1);
    expect(soloTaskService.completeSoloTask).toHaveBeenCalledWith(101);
    expect(completeBtn.disabled).toBe(true);

    deferredComplete.resolve({
      ok: true,
      data: {
        task: {
          ...ACTIVE_SOLO_TASK,
          status: 'completed',
          progress: 100,
          updatedAt: '2026-12-15T12:00:00.000Z',
        },
      },
    });

    expect(await screen.findByText(/Task Completed \(#101\)/i)).toBeTruthy();
    expect(soloTaskService.completeSoloTask).toHaveBeenCalledTimes(1);
  });

  it('releases create and drawer locks after failed requests so the user can retry', async () => {
    const user = userEvent.setup();
    const createdTask = {
      ...ACTIVE_SOLO_TASK,
      id: 301,
      title: 'Retryable Solo task',
      status: 'pending',
      progress: 0,
    };

    soloTaskService.listSoloTasks.mockResolvedValueOnce({
      ok: true,
      data: { workspace: { id: 1 }, tasks: [] },
    });
    soloTaskService.createSoloTask
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        message: 'Temporary create outage.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: { task: createdTask },
      });
    soloTaskService.completeSoloTask
      .mockResolvedValueOnce({
        ok: false,
        status: 500,
        message: 'Temporary complete outage.',
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          task: {
            ...createdTask,
            status: 'completed',
            progress: 100,
            updatedAt: '2026-12-15T12:05:00.000Z',
          },
        },
      });

    renderMyTasksPage();

    await user.click(
      await screen.findByRole('button', { name: 'New Personal Task' }),
    );
    await user.type(
      screen.getByLabelText(/Task Title/i),
      'Retryable Solo task',
    );
    await user.click(screen.getByRole('button', { name: 'Create Task' }));

    expect(await screen.findByText('Temporary create outage.')).toBeTruthy();
    const retryCreateBtn = screen.getByRole('button', { name: 'Create Task' });
    expect(retryCreateBtn.disabled).toBe(false);

    await user.click(retryCreateBtn);
    expect(
      await screen.findByText(/Personal Task Created \(#301\)/i),
    ).toBeTruthy();
    expect(soloTaskService.createSoloTask).toHaveBeenCalledTimes(2);

    // Open created task and verify failed completeSoloTask releases lock for retry
    const openButtons = screen.getAllByRole('button', { name: 'Open Details' });
    await user.click(openButtons[0]);

    await user.click(
      screen.getByRole('button', { name: 'Mark Complete (100%)' }),
    );
    expect(await screen.findByText('Temporary complete outage.')).toBeTruthy();

    const retryCompleteBtn = screen.getByRole('button', {
      name: 'Mark Complete (100%)',
    });
    expect(retryCompleteBtn.disabled).toBe(false);
    await user.click(retryCompleteBtn);

    expect(await screen.findByText(/Task Completed \(#301\)/i)).toBeTruthy();
    expect(soloTaskService.completeSoloTask).toHaveBeenCalledTimes(2);
  });

  it('preserves Solo task editing, progress updates, reopening, and archiving while locking duplicates', async () => {
    const user = userEvent.setup();

    soloTaskService.listSoloTasks
      .mockResolvedValueOnce({
        ok: true,
        data: {
          workspace: { id: 1 },
          tasks: [ACTIVE_SOLO_TASK, COMPLETED_SOLO_TASK],
        },
      })
      .mockResolvedValueOnce({
        ok: true,
        data: {
          workspace: { id: 1 },
          tasks: [COMPLETED_SOLO_TASK],
        },
      });

    soloTaskService.updateSoloTask.mockResolvedValueOnce({
      ok: true,
      data: {
        task: {
          ...ACTIVE_SOLO_TASK,
          title: 'Updated capstone title',
          updatedAt: '2026-12-15T12:10:00.000Z',
        },
      },
    });
    soloTaskService.updateSoloTaskProgress.mockResolvedValueOnce({
      ok: true,
      data: {
        task: {
          ...ACTIVE_SOLO_TASK,
          title: 'Updated capstone title',
          progress: 75,
          updatedAt: '2026-12-15T12:15:00.000Z',
        },
      },
    });
    soloTaskService.reopenSoloTask.mockResolvedValueOnce({
      ok: true,
      data: {
        task: {
          ...COMPLETED_SOLO_TASK,
          status: 'in_progress',
          progress: 80,
          updatedAt: '2026-12-15T12:20:00.000Z',
        },
      },
    });
    soloTaskService.archiveSoloTask.mockResolvedValueOnce({
      ok: true,
      data: { archived: true },
    });

    renderMyTasksPage();

    // 1. Edit + Progress + Archive on active Solo task (#101)
    const activeRow = (
      await screen.findAllByText('Draft capstone architecture')
    )[0].closest('tr');
    await user.click(
      within(activeRow).getByRole('button', { name: 'Open Details' }),
    );

    await user.click(screen.getByRole('button', { name: 'Edit Task' }));
    const editTitleInput = screen.getByLabelText(/^Title/i);
    fireEvent.change(editTitleInput, {
      target: { value: 'Updated capstone title' },
    });
    await user.click(screen.getByRole('button', { name: 'Save Changes' }));

    expect(await screen.findByText(/Task Updated \(#101\)/i)).toBeTruthy();
    expect(soloTaskService.updateSoloTask).toHaveBeenCalledTimes(1);

    const progressInput = screen.getByLabelText('Progress percentage');
    fireEvent.change(progressInput, { target: { value: '75' } });
    await user.click(screen.getByRole('button', { name: 'Save Progress' }));

    expect(await screen.findByText(/Progress Saved \(#101\)/i)).toBeTruthy();
    expect(soloTaskService.updateSoloTaskProgress).toHaveBeenCalledWith(101, 75);

    await user.click(screen.getByRole('button', { name: 'Archive Task' }));
    await user.click(screen.getByRole('button', { name: 'Confirm Archive' }));

    expect(await screen.findByText(/Task Archived \(#101\)/i)).toBeTruthy();
    expect(soloTaskService.archiveSoloTask).toHaveBeenCalledWith(101);
    expect(screen.queryByText('Updated capstone title')).toBeNull();

    // 2. Reopen completed Solo task (#102)
    const completedRow = screen
      .getAllByText('Finalize schema migration')[0]
      .closest('tr');
    await user.click(
      within(completedRow).getByRole('button', { name: 'Open Details' }),
    );

    await user.click(screen.getByRole('button', { name: 'Reopen Task' }));
    const reopenProgressInput = screen.getByLabelText(
      'Reopening progress percentage',
    );
    fireEvent.change(reopenProgressInput, { target: { value: '80' } });
    fireEvent.change(screen.getByLabelText(/Reason for Reopening/i), {
      target: { value: 'Need extra test cases' },
    });
    await user.click(screen.getByRole('button', { name: 'Confirm Reopen' }));

    expect(await screen.findByText(/Task Reopened \(#102\)/i)).toBeTruthy();
    expect(soloTaskService.reopenSoloTask).toHaveBeenCalledWith(102, {
      progress: 80,
      reason: 'Need extra test cases',
    });
  });
});
