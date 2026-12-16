import { useEffect, useId, useRef, useState } from 'react';
import { useNavigate } from 'react-router';
import Badge from '../components/Badge.jsx';
import Icon from '../components/Icon.jsx';
import { useAuth } from '../hooks/useAuth.js';
import './Topbar.css';

function getInitials(label) {
  const parts = String(label || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return 'ST';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function formatRoleLabel(accountRole) {
  if (accountRole === 'system_admin') return 'System Admin';
  if (accountRole === 'standard_user') return 'Standard Account';
  return 'Authenticated Session';
}

function Topbar({
  title,
  breadcrumb,
  badgeText = 'Sample Data Preview',
  badgeVariant = 'blue',
  isMenuOpen,
  sidebarId,
  menuButtonRef,
  onOpenMenu,
}) {
  const navigate = useNavigate();
  const { user, logout } = useAuth();
  const [isProfileMenuOpen, setIsProfileMenuOpen] = useState(false);
  const [isLoggingOut, setIsLoggingOut] = useState(false);
  const [logoutError, setLogoutError] = useState('');

  const menuContainerRef = useRef(null);
  const triggerRef = useRef(null);
  const logoutItemRef = useRef(null);
  const triggerId = useId();
  const menuId = useId();

  const displayName = user?.displayName || user?.username || 'Authenticated User';
  const username = user?.username ? `@${user.username}` : '';
  const displayRole = user ? formatRoleLabel(user.accountRole) : 'SmartTask Workspace';
  const initials = getInitials(displayName);

  useEffect(() => {
    if (!isProfileMenuOpen) {
      return undefined;
    }

    const handlePointerDown = (event) => {
      if (isLoggingOut) return;
      if (
        menuContainerRef.current &&
        !menuContainerRef.current.contains(event.target)
      ) {
        setIsProfileMenuOpen(false);
      }
    };

    const handleKeyDown = (event) => {
      if (event.key === 'Escape' && !isLoggingOut) {
        event.preventDefault();
        setIsProfileMenuOpen(false);
        triggerRef.current?.focus();
      }
    };

    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [isProfileMenuOpen, isLoggingOut]);

  const handleToggleMenu = () => {
    setLogoutError('');
    setIsProfileMenuOpen((prev) => !prev);
  };

  const handleTriggerKeyDown = (event) => {
    if (event.key === 'ArrowDown') {
      event.preventDefault();
      setLogoutError('');
      setIsProfileMenuOpen(true);
      window.requestAnimationFrame(() => {
        logoutItemRef.current?.focus();
      });
    }
  };

  const handleMenuKeyDown = (event) => {
    if (
      event.key === 'ArrowDown' ||
      event.key === 'ArrowUp' ||
      event.key === 'Home' ||
      event.key === 'End'
    ) {
      event.preventDefault();
      logoutItemRef.current?.focus();
    } else if (event.key === 'Tab') {
      setIsProfileMenuOpen(false);
    }
  };

  const handleLogout = async () => {
    if (isLoggingOut) {
      return;
    }

    setLogoutError('');
    setIsLoggingOut(true);
    const result = await logout();
    setIsLoggingOut(false);

    if (result?.ok) {
      setIsProfileMenuOpen(false);
      navigate('/login', { replace: true });
      return;
    }

    setLogoutError(
      result?.message ||
        'Sign-out failed. Your session may still be active. Please try again.',
    );
  };

  return (
    <header className="st-topbar">
      <div className="st-topbar__left">
        <button
          ref={menuButtonRef}
          type="button"
          className="st-topbar__menu-btn"
          onClick={onOpenMenu}
          aria-label="Open navigation menu"
          aria-expanded={isMenuOpen}
          aria-controls={sidebarId}
        >
          <Icon name="menu" size={18} />
        </button>

        <div className="st-topbar__title-wrap">
          {breadcrumb ? (
            <div className="st-topbar__breadcrumb">{breadcrumb}</div>
          ) : null}
          <div className="st-topbar__title">{title}</div>
        </div>
      </div>

      <div className="st-topbar__right">
        {badgeText ? (
          <Badge
            variant={badgeVariant}
            dot
            className="st-topbar__preview-badge"
          >
            {badgeText}
          </Badge>
        ) : null}

        <div className="st-topbar__profile-menu" ref={menuContainerRef}>
          <button
            ref={triggerRef}
            id={triggerId}
            type="button"
            className={`st-topbar__profile ${
              isProfileMenuOpen ? 'st-topbar__profile--open' : ''
            }`}
            aria-haspopup="menu"
            aria-expanded={isProfileMenuOpen}
            aria-controls={isProfileMenuOpen ? menuId : undefined}
            aria-label={`Account menu for ${displayName}`}
            title={user?.email || displayName}
            onClick={handleToggleMenu}
            onKeyDown={handleTriggerKeyDown}
          >
            <span className="st-topbar__avatar" aria-hidden="true">
              {initials}
            </span>
            <div className="st-topbar__profile-text">
              <span className="st-topbar__user">{displayName}</span>
              <span className="st-topbar__role">
                {username || displayRole}
              </span>
            </div>
            <Icon
              name="chevronDown"
              size={14}
              className={`st-topbar__chevron ${
                isProfileMenuOpen ? 'st-topbar__chevron--open' : ''
              }`}
            />
          </button>

          {isProfileMenuOpen ? (
            <div
              id={menuId}
              role="menu"
              aria-labelledby={triggerId}
              className="st-topbar__dropdown"
              onKeyDown={handleMenuKeyDown}
            >
              <div className="st-topbar__dropdown-header">
                <div className="st-topbar__dropdown-name">{displayName}</div>
                {username ? (
                  <div className="st-topbar__dropdown-username">{username}</div>
                ) : null}
                <div className="st-topbar__dropdown-role">{displayRole}</div>
              </div>

              {logoutError ? (
                <div className="st-topbar__dropdown-error" role="alert">
                  {logoutError}
                </div>
              ) : null}

              <div className="st-topbar__dropdown-divider" role="separator" />

              <button
                ref={logoutItemRef}
                type="button"
                role="menuitem"
                className="st-topbar__dropdown-item st-topbar__dropdown-item--danger"
                onClick={handleLogout}
                disabled={isLoggingOut}
              >
                <Icon name="logout" size={15} />
                <span>{isLoggingOut ? 'Logging out...' : 'Logout'}</span>
              </button>
            </div>
          ) : null}
        </div>
      </div>
    </header>
  );
}

export default Topbar;
