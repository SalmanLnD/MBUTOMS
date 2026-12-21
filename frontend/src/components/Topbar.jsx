import AsyncButton from './AsyncButton.jsx';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useNavigate, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext.jsx';
import { useTheme } from '../context/ThemeContext.jsx';
import { useLoginModal } from '../context/LoginModalContext.jsx';
import StyledSelect from './StyledSelect.jsx';
import NotificationBell from './NotificationBell.jsx';
import DeviceSettings from './DeviceSettings.jsx';
import { CalendarIcon, MoonIcon, SunIcon } from './icons.jsx';
import { formatRole, getErrorMessage } from '../utils/helpers.js';
import { ROLES } from '../utils/roles.js';
import { showError } from '../utils/toast.js';
import { demoWorkspace } from '../services/api.js';
import { useAcademicTerm } from '../context/AcademicTermContext.jsx';
import { safeCalendarUrl } from '../utils/academicTerm.js';
import AcademicTermControls from './AcademicTermControls.jsx';

const ACADEMIC_CALENDARS_URL = 'https://drive.google.com/drive/u/1/folders/1GvF_2ieWFGKaFfVvPTSaVG1bl87WQD3J';

const Topbar = ({ title }) => {
  const academic = useAcademicTerm();
  const calendarUrl = safeCalendarUrl(academic?.enabled ? academic.viewedTerm?.calendarUrl : ACADEMIC_CALENDARS_URL);
  const {
    user,
    logout,
    canImpersonateUsers,
    fetchImpersonationTargets,
    startImpersonation,
    stopImpersonation,
  } = useAuth();
  const { isDark, toggleTheme } = useTheme();
  const { openLoginModal } = useLoginModal();
  const navigate = useNavigate();
  const location = useLocation();
  const showAcademicCalendars = location.pathname === '/timetable';
  const [targets, setTargets] = useState([]);
  const [loadingTargets, setLoadingTargets] = useState(false);
  const [switchingView, setSwitchingView] = useState(false);

  const loadTargets = useCallback(async () => {
    if (!canImpersonateUsers()) return;
    setLoadingTargets(true);
    try {
      const list = await fetchImpersonationTargets();
      setTargets(list);
    } catch (err) {
      showError(getErrorMessage(err));
    } finally {
      setLoadingTargets(false);
    }
  }, [canImpersonateUsers, fetchImpersonationTargets]);

  useEffect(() => {
    loadTargets();
  }, [loadTargets]);

  const handleLogout = async () => {
    await logout();
    navigate('/timetable');
  };

  const handleLogin = () => {
    openLoginModal();
  };

  const handleViewAsTrainer = async (userId) => {
    if (!userId || switchingView) return;
    setSwitchingView(true);
    try {
      await startImpersonation(userId);
      navigate('/dashboard');
      window.location.reload();
    } catch (err) {
      showError(getErrorMessage(err));
    } finally {
      setSwitchingView(false);
    }
  };

  const handleExitTrainerView = async () => {
    if (switchingView) return;
    setSwitchingView(true);
    try {
      await stopImpersonation();
      navigate('/dashboard');
      window.location.reload();
    } catch (err) {
      showError(getErrorMessage(err));
    } finally {
      setSwitchingView(false);
    }
  };

  const impersonationOptions = useMemo(
    () => [
      { value: '', label: loadingTargets ? 'Loading trainers...' : 'View as trainer...' },
      ...targets.map((target) => {
        const parts = [`${target.name} (${target.employeeId})`];
        if (target.role === ROLES.SUBJECT_COORDINATOR || target.role === ROLES.EVALUATOR) {
          parts.push(formatRole(target.role));
        }
        if (target.employmentStatus === 'relocated') parts.push('Relocated');
        else if (target.employmentStatus === 'resigned') parts.push('Resigned');
        return {
          value: target._id,
          label: parts.join(' · '),
        };
      }),
    ],
    [loadingTargets, targets]
  );

  return (
    <>
      {user?.isDemo && <div className="demo-workspace-banner" role="status">
        <span><strong>Demo workspace</strong> · Edits stay in this browser. Sallu reads live data.</span>
        <AsyncButton type="button" className="btn btn-sm btn-outline-primary" onClick={() => {
          demoWorkspace.reset(user.demoAccountId || user._id); window.location.reload();
        }}>Reset demo changes</AsyncButton>
      </div>}
      {user?.impersonating && (
        <div className="impersonation-banner d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
          <span className="small">
            Viewing as <strong>{user.name}</strong> (trainer preview)
          </span>
          <AsyncButton
            type="button"
            className="btn btn-sm btn-outline-primary"
            onClick={handleExitTrainerView}
            disabled={switchingView}
          >
            Exit trainer view
          </AsyncButton>
        </div>
      )}

      <header className="topbar">
        <h1>{title}</h1>
        {(showAcademicCalendars || (user && canImpersonateUsers())) && (
          <div className="topbar-tools">
            {user && canImpersonateUsers() && (
              <div className="topbar-view-as">
                <StyledSelect value="" onChange={(event) => handleViewAsTrainer(event.target.value)}
                  options={impersonationOptions} placeholder="View as trainer..." aria-label="View as trainer"
                  disabled={switchingView || loadingTargets} />
              </div>
            )}
            {showAcademicCalendars && (
            calendarUrl ? (
            <a
              href={calendarUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-outline-primary btn-sm topbar-calendars-btn d-inline-flex align-items-center gap-2"
            >
              <CalendarIcon size={16} />
              <span className="d-none d-sm-inline">Academic Calendars</span>
              <span className="d-inline d-sm-none">Calendars</span>
            </a>
            ) : <span className="small text-muted">Academic calendar not configured for this semester</span>
            )}
          </div>
        )}
        <div className="topbar-actions">
          <DeviceSettings />
          {user ? (
            <>
              <NotificationBell />

              <AsyncButton
                type="button"
                className="btn btn-outline-secondary btn-sm theme-toggle-btn d-inline-flex align-items-center justify-content-center"
                onClick={toggleTheme}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                title={isDark ? 'Light mode' : 'Dark mode'}
              >
                {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
              </AsyncButton>

              <span className="topbar-user small" title={`${user.name} · ${formatRole(user.isDemo && !user.impersonating ? 'demo' : user.role)}`}>
                {user.name} · {formatRole(user.isDemo && !user.impersonating ? 'demo' : user.role)}
              </span>

              <AsyncButton type="button" className="btn btn-outline-danger btn-sm" onClick={handleLogout}>
                Logout
              </AsyncButton>
            </>
          ) : (
            <>
              <AsyncButton
                type="button"
                className="btn btn-outline-secondary btn-sm theme-toggle-btn d-inline-flex align-items-center justify-content-center"
                onClick={toggleTheme}
                aria-label={isDark ? 'Switch to light mode' : 'Switch to dark mode'}
                title={isDark ? 'Light mode' : 'Dark mode'}
              >
                {isDark ? <SunIcon size={16} /> : <MoonIcon size={16} />}
              </AsyncButton>
              <AsyncButton type="button" className="btn btn-primary btn-sm" onClick={handleLogin}>
                Login
              </AsyncButton>
            </>
          )}
        </div>
      </header>
      <AcademicTermControls />
    </>
  );
};

export default Topbar;
