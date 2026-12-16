import { NavLink } from 'react-router';
import Icon from '../components/Icon.jsx';
import { getVisibleNavigationGroups } from '../utils/navigationConfig.js';
import './Sidebar.css';

function getSidebarStatusModifier(item) {
  if (item.availabilityStatus === 'live') {
    return 'live';
  }
  if (item.availabilityStatus === 'under_development') {
    return 'dev';
  }
  return 'soon';
}

function Sidebar({ id = 'primary-sidebar', onClose, onNavigate }) {
  const visibleNavigationGroups = getVisibleNavigationGroups();

  return (
    <aside id={id} className="st-sidebar" aria-label="Primary navigation">
      <div className="st-sidebar__brand">
        <div className="st-sidebar__brand-group">
          <span className="st-sidebar__logo" aria-hidden="true">
            ST
          </span>
          <div className="st-sidebar__brand-text">
            <span className="st-sidebar__name">SmartTask</span>
            <span className="st-sidebar__tagline">
              Task &amp; Workload Platform
            </span>
          </div>
        </div>
        {onClose ? (
          <button
            type="button"
            className="st-sidebar__close"
            onClick={onClose}
            aria-label="Close navigation menu"
          >
            <Icon name="close" size={16} />
          </button>
        ) : null}
      </div>

      <nav className="st-sidebar__nav">
        {visibleNavigationGroups.map((group) => (
          <div key={group.label}>
            <div className="st-sidebar__group-label">{group.label}</div>
            <ul className="st-sidebar__list">
              {group.items.map((item) => {
                const statusMod = getSidebarStatusModifier(item);
                const showStatusTag = item.id !== 'dashboard' && item.statusLabel;
                return (
                  <li key={item.id}>
                    <NavLink
                      to={item.path}
                      end={item.path === '/dashboard'}
                      onClick={onNavigate || onClose}
                      className={({ isActive }) =>
                        [
                          'st-sidebar__item',
                          !item.isImplemented ? 'st-sidebar__item--planned' : '',
                          isActive ? 'st-sidebar__item--active' : '',
                        ]
                          .filter(Boolean)
                          .join(' ')
                      }
                    >
                      <span className="st-sidebar__item-main">
                        <Icon name={item.icon} size={17} />
                        <span>{item.title}</span>
                      </span>
                      {showStatusTag ? (
                        <span
                          className={`st-sidebar__status st-sidebar__status--${statusMod}`}
                        >
                          {item.statusLabel}
                        </span>
                      ) : null}
                    </NavLink>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      <div className="st-sidebar__footer">
        <div className="st-sidebar__workspace-label">SmartTask Workspace</div>
        <div className="st-sidebar__workspace-name">
          Solo &amp; Teams Active
        </div>
        <div className="st-sidebar__workspace-meta">
          My Tasks &amp; Teams live · More rolling out
        </div>
      </div>
    </aside>
  );
}

export default Sidebar;
