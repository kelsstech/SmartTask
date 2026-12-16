import SectionCard from '../components/SectionCard';
import { useAuth } from '../hooks/useAuth';
import './SettingsPage.css';

function SettingsPage() {
  const { user } = useAuth();

  const profileFields = [
    { label: 'Username', value: user?.username },
    { label: 'Email Address', value: user?.email },
    { label: 'Account Role', value: user?.role },
  ];

  return (
    <main className="st-settings">
      <header className="st-settings__header">
        <div>
          <h1 className="st-settings__title">Settings</h1>
          <p className="st-settings__subtitle">
            Manage your account information and preferences.
          </p>
        </div>
      </header>

      <SectionCard
        title="Account Profile"
        subtitle="Your authenticated SmartTask account information."
      >
        <div className="st-settings__profile">
          {profileFields.map((field) => (
            <div className="st-settings__field" key={field.label}>
              <span className="st-settings__label">{field.label}</span>
              <span className="st-settings__value">
                {field.value || 'Not available'}
              </span>
            </div>
          ))}
        </div>
      </SectionCard>
    </main>
  );
}

export default SettingsPage;
