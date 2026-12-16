import { Link } from 'react-router';
import Badge from '../components/Badge.jsx';
import Icon from '../components/Icon.jsx';
import SectionCard from '../components/SectionCard.jsx';
import './ModulePlaceholderPage.css';

function ModulePlaceholderPage({ module }) {
  const isUnderDevelopment = module.availabilityStatus === 'under_development';

  return (
    <div className="st-placeholder">
      <div className="st-placeholder__header">
        <div>
          <h1 className="st-placeholder__title">{module.title}</h1>
          <p className="st-placeholder__subtitle">{module.summary}</p>
        </div>
        <Badge variant={module.badgeVariant || 'neutral'} dot>
          {module.badgeText || 'Coming Soon'}
        </Badge>
      </div>

      <div className="st-placeholder__notice" role="status">
        <span className="st-placeholder__notice-icon" aria-hidden="true">
          <Icon name="info" size={16} />
        </span>
        <div>
          {isUnderDevelopment ? (
            <>
              <strong>Under Development:</strong> {module.title} is actively in
              development and is not connected to a live ML prediction model in
              this deployment. No simulated or fabricated risk predictions are
              displayed.
            </>
          ) : (
            <>
              <strong>Coming Soon:</strong> {module.title} is part of
              SmartTask&apos;s gradual feature rollout and is not enabled in this
              deployment yet. Use <strong>My Tasks</strong> for live personal
              task management.
            </>
          )}
        </div>
      </div>

      <SectionCard
        title={`Planned Scope: ${module.title}`}
        subtitle="Capabilities scheduled for gradual activation in upcoming releases"
        action={<Icon name={module.icon} size={18} />}
      >
        <div className="st-placeholder__card-body">
          <ul className="st-placeholder__scope-list">
            {module.plannedCapabilities.map((capability) => (
              <li key={capability} className="st-placeholder__scope-item">
                <span
                  className="st-placeholder__scope-dot"
                  aria-hidden="true"
                />
                <span>{capability}</span>
              </li>
            ))}
          </ul>

          <div className="st-placeholder__actions">
            <span className="st-placeholder__route-path">
              Route: {module.path}
            </span>
            <Link to="/tasks" className="st-placeholder__back-link">
              Return to Solo Workspace
            </Link>
          </div>
        </div>
      </SectionCard>
    </div>
  );
}

export default ModulePlaceholderPage;
