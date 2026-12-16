import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';

import App from '../src/App.jsx';
import Sidebar from '../src/layouts/Sidebar.jsx';
import * as authService from '../src/services/authService.js';
import * as projectService from '../src/services/projectService.js';
import * as teamService from '../src/services/teamService.js';
import {
  getRouteMeta,
  isPreviewModulesEnabled,
  PLACEHOLDER_NAV_ITEMS,
} from '../src/utils/navigationConfig.js';

vi.mock('../src/services/authService.js', () => ({
  clearSessionCsrfMemory: vi.fn(),
  getSession: vi.fn(),
  loginWithPassword: vi.fn(),
  logoutSession: vi.fn(),
}));

vi.mock('../src/services/teamService.js', () => ({
  listTeams: vi.fn(),
  listTeamMembers: vi.fn(),
  listTeamDelegations: vi.fn(),
}));

vi.mock('../src/services/projectService.js', () => ({
  listTeamProjects: vi.fn(),
  createProject: vi.fn(),
  getProject: vi.fn(),
  updateProject: vi.fn(),
  archiveProject: vi.fn(),
  listProjectMembers: vi.fn(),
  listProjectTasks: vi.fn(),
  addProjectMember: vi.fn(),
  changeProjectMemberRole: vi.fn(),
  removeProjectMember: vi.fn(),
}));

describe('Sidebar navigation status and /projects route registration', () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('shows Projects as Live while keeping planned modules unchanged', () => {
    render(
      <MemoryRouter initialEntries={['/projects']}>
        <Sidebar />
      </MemoryRouter>,
    );

    const nav = screen.getByRole('navigation');
    const projectsLink = within(nav).getByRole('link', { name: /Projects/i });
    expect(projectsLink.getAttribute('href')).toBe('/projects');
    expect(within(projectsLink).getByText('Live')).toBeTruthy();
    expect(within(projectsLink).queryByText('Coming Soon')).toBeNull();
    expect(projectsLink.className).not.toContain('st-sidebar__item--planned');

    const expectedStatuses = [
      ['AI Deadline Risk', 'Under Dev'],
      ['Calendar', 'Coming Soon'],
      ['Team Workload', 'Coming Soon'],
      ['Analytics & Reports', 'Coming Soon'],
      ['Chat', 'Coming Soon'],
      ['Settings', 'Coming Soon'],
    ];

    for (const [label, status] of expectedStatuses) {
      const link = within(nav).getByRole('link', { name: new RegExp(label, 'i') });
      expect(within(link).getByText(status)).toBeTruthy();
      expect(link.className).toContain('st-sidebar__item--planned');
    }
  });

  it('returns Live metadata for /projects and excludes projects from placeholder routes', () => {
    const meta = getRouteMeta('/projects');
    expect(meta.id).toBe('projects');
    expect(meta.path).toBe('/projects');
    expect(meta.isImplemented).toBe(true);
    expect(meta.availabilityStatus).toBe('live');
    expect(meta.statusLabel).toBe('Live');
    expect(meta.isNotFound).toBe(false);
    expect(PLACEHOLDER_NAV_ITEMS.some((item) => item.id === 'projects')).toBe(
      false,
    );
    expect(isPreviewModulesEnabled({ VITE_ENABLE_PREVIEW_MODULES: 'false' })).toBe(
      false,
    );
  });

  it('renders ProjectsPage at /projects inside App even when VITE_ENABLE_PREVIEW_MODULES is false', async () => {
    vi.stubEnv('VITE_ENABLE_PREVIEW_MODULES', 'false');

    authService.getSession.mockResolvedValue({
      ok: true,
      data: {
        user: {
          id: 2,
          username: 'leader_two',
          displayName: 'Leader Two',
          accountRole: 'standard_user',
        },
        needsOnboarding: false,
        csrfToken: 'csrf-token',
      },
    });
    teamService.listTeams.mockResolvedValue({
      ok: true,
      data: { teams: [] },
    });
    projectService.listTeamProjects.mockResolvedValue({
      ok: true,
      data: { teamId: 10, projects: [] },
    });

    render(
      <MemoryRouter initialEntries={['/projects']}>
        <App />
      </MemoryRouter>,
    );

    expect(
      await screen.findByRole('heading', { name: 'Projects' }),
    ).toBeTruthy();
    expect(screen.queryByText(/Page Not Found/i)).toBeNull();
    expect(
      await screen.findByRole('heading', { name: 'No active teams' }),
    ).toBeTruthy();
  });
});
