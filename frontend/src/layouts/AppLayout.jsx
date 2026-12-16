import { Suspense, useEffect, useRef, useState } from 'react';
import { Outlet, useLocation } from 'react-router';
import RouteLoadingFallback from '../components/RouteLoadingFallback.jsx';
import { getRouteMeta } from '../utils/navigationConfig.js';
import Sidebar from './Sidebar.jsx';
import Topbar from './Topbar.jsx';
import './AppLayout.css';

const SIDEBAR_ID = 'smarttask-primary-sidebar';
const MOBILE_MEDIA_QUERY = '(max-width: 1023px)';
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled]):not([type="hidden"])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(', ');

function readIsMobileViewport() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia(MOBILE_MEDIA_QUERY).matches;
}

function AppLayout() {
  const [isMobileMenuOpen, setIsMobileMenuOpen] = useState(false);
  const [isMobileViewport, setIsMobileViewport] = useState(readIsMobileViewport);
  const location = useLocation();
  const routeMeta = getRouteMeta(location.pathname);

  const sidebarSlotRef = useRef(null);
  const menuButtonRef = useRef(null);
  const shouldRestoreFocusRef = useRef(false);
  const wasMobileDrawerActiveRef = useRef(false);

  const isMobileDrawerActive = isMobileViewport && isMobileMenuOpen;

  useEffect(() => {
    document.title = `${routeMeta.title} — SmartTask`;
  }, [routeMeta.title]);

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
      return undefined;
    }

    const mediaQuery = window.matchMedia(MOBILE_MEDIA_QUERY);
    const handleViewportChange = (event) => {
      setIsMobileViewport(event.matches);
      if (!event.matches) {
        shouldRestoreFocusRef.current = false;
        setIsMobileMenuOpen(false);
      }
    };

    if (typeof mediaQuery.addEventListener === 'function') {
      mediaQuery.addEventListener('change', handleViewportChange);
      return () => mediaQuery.removeEventListener('change', handleViewportChange);
    }

    mediaQuery.addListener(handleViewportChange);
    return () => mediaQuery.removeListener(handleViewportChange);
  }, []);

  useEffect(() => {
    const wasActive = wasMobileDrawerActiveRef.current;
    wasMobileDrawerActiveRef.current = isMobileDrawerActive;

    if (isMobileDrawerActive && !wasActive) {
      const slotNode = sidebarSlotRef.current;
      if (slotNode) {
        const focusable = slotNode.querySelectorAll(FOCUSABLE_SELECTOR);
        if (focusable.length > 0) {
          focusable[0].focus();
        } else {
          slotNode.focus();
        }
      }
    } else if (!isMobileDrawerActive && wasActive) {
      if (shouldRestoreFocusRef.current) {
        shouldRestoreFocusRef.current = false;
        menuButtonRef.current?.focus();
      }
    }
  }, [isMobileDrawerActive]);

  useEffect(() => {
    if (!isMobileDrawerActive) return undefined;

    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        if (event.defaultPrevented) {
          return;
        }
        event.preventDefault();
        shouldRestoreFocusRef.current = true;
        setIsMobileMenuOpen(false);
        return;
      }

      if (event.key === 'Tab') {
        const slotNode = sidebarSlotRef.current;
        if (!slotNode) {
          return;
        }
        const focusable = Array.from(
          slotNode.querySelectorAll(FOCUSABLE_SELECTOR),
        );
        if (focusable.length === 0) {
          event.preventDefault();
          slotNode.focus();
          return;
        }

        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        const active = document.activeElement;

        if (!slotNode.contains(active)) {
          event.preventDefault();
          (event.shiftKey ? last : first).focus();
          return;
        }

        if (event.shiftKey && active === first) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && active === last) {
          event.preventDefault();
          first.focus();
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [isMobileDrawerActive]);

  const closeDrawer = ({ restoreFocus = false } = {}) => {
    shouldRestoreFocusRef.current = restoreFocus;
    setIsMobileMenuOpen(false);
  };

  return (
    <div className="st-layout">
      <a className="st-skip-link" href="#main-content">
        Skip to main content
      </a>

      <button
        type="button"
        className={`st-layout__backdrop ${
          isMobileDrawerActive ? 'st-layout__backdrop--visible' : ''
        }`}
        aria-label="Close navigation overlay"
        aria-hidden="true"
        tabIndex={-1}
        onClick={() => closeDrawer({ restoreFocus: true })}
      />

      <div
        ref={sidebarSlotRef}
        className={`st-layout__sidebar-slot ${
          isMobileDrawerActive ? 'st-layout__sidebar-slot--open' : ''
        }`}
        role={isMobileDrawerActive ? 'dialog' : undefined}
        aria-modal={isMobileDrawerActive ? 'true' : undefined}
        aria-label={isMobileDrawerActive ? 'Primary navigation' : undefined}
        tabIndex={isMobileDrawerActive ? -1 : undefined}
      >
        <Sidebar
          id={SIDEBAR_ID}
          onClose={() => closeDrawer({ restoreFocus: true })}
          onNavigate={() => closeDrawer({ restoreFocus: false })}
        />
      </div>

      <div
        className="st-layout__main-column"
        inert={isMobileDrawerActive}
        aria-hidden={isMobileDrawerActive || undefined}
      >
        <Topbar
          title={routeMeta.title}
          breadcrumb={routeMeta.breadcrumb}
          badgeText={routeMeta.badgeText}
          badgeVariant={
            routeMeta.isNotFound ? 'red' : routeMeta.badgeVariant || 'blue'
          }
          isMenuOpen={isMobileDrawerActive}
          sidebarId={SIDEBAR_ID}
          menuButtonRef={menuButtonRef}
          onOpenMenu={() => setIsMobileMenuOpen(true)}
        />
        <main id="main-content" className="st-layout__content" tabIndex={-1}>
          <Suspense fallback={<RouteLoadingFallback message="Loading workspace..." />}>
            <Outlet />
          </Suspense>
        </main>
      </div>
    </div>
  );
}

export default AppLayout;
