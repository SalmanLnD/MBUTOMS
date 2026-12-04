import AsyncButton from '../components/AsyncButton.jsx';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import LoadingSpinner from '../components/LoadingSpinner.jsx';
import TopicTrackerSpreadsheet from '../components/TopicTrackerSpreadsheet.jsx';
import TopicTrackerSheetSetupModal from '../components/TopicTrackerSheetSetupModal.jsx';
import TopicTrackerClassSummaryTab from '../components/TopicTrackerClassSummaryTab.jsx';
import TopicTrackerCancellationsTab from '../components/TopicTrackerCancellationsTab.jsx';
import TimetableExecutionTab from '../components/TimetableExecutionTab.jsx';
import TopicTrackerPendingBacklogTab from '../components/TopicTrackerPendingBacklogTab.jsx';
import { useAuth } from '../context/AuthContext.jsx';
import { getTopicTrackerOverview, getTopicTrackerSheetStatus } from '../services/topicTrackerService.js';
import { getErrorMessage, toInputDate } from '../utils/helpers.js';
import { showError } from '../utils/toast.js';
import { getTopicTrackerStatusBadgeClass } from '../utils/topicTrackerConstants.js';
import { ROLES } from '../utils/roles.js';
import { SheetIcon, ExternalLinkIcon } from '../components/icons.jsx';
import '../styles/topic-tracker.css';
import ActionCount from '../components/ActionCount.jsx';
import { useActionCounts } from '../context/ActionCountsContext.jsx';
import { TOPIC_TRACKER_UPDATED } from '../utils/topicTrackerEvents.js';

const getNotificationTarget = (search) => {
  const params = new URLSearchParams(search);
  const tab = params.get('tab') || '';
  const entryId = params.get('entry') || '';
  const scheduleId = params.get('schedule') || '';
  if (tab === 'cancellations' && entryId) {
    return { tab: 'cancellations', entryId };
  }
  if (!entryId && !scheduleId) return null;
  return {
    tab: 'day',
    entryId,
    scheduleId,
    date: params.get('date') || toInputDate(new Date()),
    subjectId: params.get('subject') || undefined,
    trainerId: params.get('trainer') || undefined,
  };
};

const TopicTracker = () => {
  const { hasRole, user } = useAuth();
  const { counts } = useActionCounts();
  const location = useLocation();
  const navigate = useNavigate();
  const isTrainer = hasRole(ROLES.TRAINER) || hasRole(ROLES.EVALUATOR);
  const isCoordinator = user?.role === ROLES.SUBJECT_COORDINATOR;
  // Exact role check — subject coordinators must not get campus_manager sheet parity here.
  const canManageSheets = [ROLES.ADMIN, ROLES.MANAGER, ROLES.CAMPUS_MANAGER].includes(user?.role);
  const showOverview = canManageSheets || isCoordinator;
  const hasLinkedTrainer = Boolean(user?.trainer);
  const canOpenOwnTracker = isTrainer || (isCoordinator && hasLinkedTrainer);

  const [notificationTarget, setNotificationTarget] = useState(
    () => getNotificationTarget(window.location.search)
  );
  const [activeTab, setActiveTab] = useState(
    () => (notificationTarget?.tab === 'cancellations' ? 'cancellations' : 'day')
  );
  const [cancellationHighlightId, setCancellationHighlightId] = useState(
    () => (notificationTarget?.tab === 'cancellations' ? notificationTarget.entryId : '')
  );
  const [selectedDate, setSelectedDate] = useState(
    () => notificationTarget?.date || toInputDate(new Date())
  );
  const [overview, setOverview] = useState(null);
  const [overviewError, setOverviewError] = useState('');
  const overviewRequest = useRef(0);
  const [loading, setLoading] = useState(true);
  const [sheetStatus, setSheetStatus] = useState(null);
  const [sheetModalOpen, setSheetModalOpen] = useState(false);
  const [spreadsheet, setSpreadsheet] = useState(null);
  const [summaryRefreshKey, setSummaryRefreshKey] = useState(0);
  const [pendingRefreshKey, setPendingRefreshKey] = useState(0);

  const loadOverview = useCallback(async () => {
    const request = ++overviewRequest.current;
    if (!showOverview || activeTab !== 'day') {
      setLoading(false);
      return;
    }
    setLoading(true);
    setOverviewError('');
    try {
      const data = await getTopicTrackerOverview(selectedDate);
      if (request !== overviewRequest.current) return;
      setOverview(data);
    } catch (err) {
      if (request !== overviewRequest.current) return;
      setOverview(null);
      setOverviewError(getErrorMessage(err));
      showError(getErrorMessage(err));
    } finally {
      if (request === overviewRequest.current) setLoading(false);
    }
  }, [selectedDate, showOverview, activeTab]);

  useEffect(() => {
    loadOverview();
    return () => { overviewRequest.current += 1; };
  }, [loadOverview]);

  useEffect(() => {
    const refresh = () => { loadOverview(); setSummaryRefreshKey((key) => key + 1); setPendingRefreshKey((key) => key + 1); };
    window.addEventListener(TOPIC_TRACKER_UPDATED, refresh);
    return () => window.removeEventListener(TOPIC_TRACKER_UPDATED, refresh);
  }, [loadOverview]);

  useEffect(() => {
    const nextTarget = getNotificationTarget(location.search);
    if (!nextTarget) return;
    setNotificationTarget((current) =>
      current?.entryId === nextTarget.entryId && current?.scheduleId === nextTarget.scheduleId
        ? current
        : nextTarget
    );
  }, [location.search]);

  useEffect(() => {
    if (!notificationTarget) return;
    if (notificationTarget.tab === 'cancellations') {
      setActiveTab('cancellations');
      setCancellationHighlightId(notificationTarget.entryId || '');
      navigate(location.pathname, { replace: true });
      return;
    }
    setActiveTab('day');
    setSelectedDate(notificationTarget.date);
    setSpreadsheet({
      date: notificationTarget.date,
      subjectId: notificationTarget.subjectId,
      trainerId: notificationTarget.trainerId,
      title: `Updated topic tracker record — ${notificationTarget.date}`,
    });
    navigate(location.pathname, { replace: true });
  }, [notificationTarget, navigate, location.pathname]);

  useEffect(() => {
    if (!canManageSheets) return;
    getTopicTrackerSheetStatus()
      .then(setSheetStatus)
      .catch(() => setSheetStatus(null));
  }, [canManageSheets, sheetModalOpen]);

  const openSpreadsheet = ({
    date = selectedDate,
    subjectId,
    trainerId,
    title,
    scheduleId,
    entryId,
  }) => {
    setSpreadsheet({
      date,
      subjectId,
      trainerId,
      title,
      highlightEntryId: entryId || '',
      highlightScheduleId: scheduleId || '',
    });
  };

  const handleTrainerOpen = () => {
    openSpreadsheet({
      subjectId: undefined,
      trainerId: user?.trainer,
      title: `My Topic Tracker — ${selectedDate}`,
    });
  };

  return (
    <>
      {showOverview && (
        <ul className="nav nav-tabs mb-3">
          <li className="nav-item">
            <AsyncButton
              type="button"
              className={`nav-link ${activeTab === 'day' ? 'active' : ''}`}
              aria-pressed={activeTab === 'day'}
              onClick={() => setActiveTab('day')}
            >
              Day overview
            </AsyncButton>
          </li>
          <li className="nav-item">
            <AsyncButton
              type="button"
              className={`nav-link ${activeTab === 'pending' ? 'active' : ''}`}
              aria-pressed={activeTab === 'pending'}
              onClick={() => setActiveTab('pending')}
            >
              Pending backlog
            </AsyncButton>
          </li>
          <li className="nav-item">
            <AsyncButton
              type="button"
              className={`nav-link ${activeTab === 'class' ? 'active' : ''}`}
              aria-pressed={activeTab === 'class'}
              onClick={() => setActiveTab('class')}
            >
              Class-wise summary
            </AsyncButton>
          </li>
          {canManageSheets && (
            <li className="nav-item">
              <AsyncButton
                type="button"
                className={`nav-link ${activeTab === 'hours' ? 'active' : ''}`}
                aria-pressed={activeTab === 'hours'}
                onClick={() => setActiveTab('hours')}
              >
                Hours
              </AsyncButton>
            </li>
          )}
          {canManageSheets && (
            <li className="nav-item">
              <AsyncButton
                type="button"
                className={`nav-link ${activeTab === 'cancellations' ? 'active' : ''}`}
                aria-pressed={activeTab === 'cancellations'}
                onClick={() => setActiveTab('cancellations')}
              >
                Cancelled sessions
                <ActionCount count={counts.cancellations} />
              </AsyncButton>
            </li>
          )}
        </ul>
      )}

      {activeTab === 'day' && (
        <div className="d-flex flex-wrap align-items-end justify-content-between gap-3 mb-4">
          <div>
            <label className="form-label mb-1" htmlFor="topic-tracker-date">Date</label>
            <input
              id="topic-tracker-date"
              type="date"
              className="form-control"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
            />
          </div>

          <div className="d-flex flex-wrap gap-2">
            {canOpenOwnTracker && (
              <AsyncButton type="button" className="btn btn-primary" onClick={handleTrainerOpen}>
                Open my tracker
              </AsyncButton>
            )}

            {canManageSheets && (
              <>
                {sheetStatus?.spreadsheetUrl && (
                  <a
                    href={sheetStatus.spreadsheetUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-outline-primary d-inline-flex align-items-center gap-2"
                  >
                    <ExternalLinkIcon size={16} />
                    Open linked sheet
                  </a>
                )}
                <AsyncButton
                  type="button"
                  className="btn btn-outline-secondary d-inline-flex align-items-center gap-2"
                  onClick={() => setSheetModalOpen(true)}
                >
                  <SheetIcon size={16} />
                  Link Google Sheet
                </AsyncButton>
              </>
            )}
          </div>
        </div>
      )}

      {showOverview && activeTab === 'pending' && (
        <div className="card table-card">
          <div className="card-body">
            <TopicTrackerPendingBacklogTab
              refreshKey={pendingRefreshKey}
              onOpenTracker={openSpreadsheet}
            />
          </div>
        </div>
      )}

      {showOverview && activeTab === 'class' && (
        <div className="card table-card">
          <div className="card-body">
            <TopicTrackerClassSummaryTab refreshKey={summaryRefreshKey} />
          </div>
        </div>
      )}

      {canManageSheets && activeTab === 'hours' && (
        <div className="card table-card">
          <div className="card-body">
            <TimetableExecutionTab />
          </div>
        </div>
      )}

      {canManageSheets && activeTab === 'cancellations' && (
        <div className="card table-card">
          <div className="card-body">
            <TopicTrackerCancellationsTab
              highlightEntryId={cancellationHighlightId}
              onHighlightComplete={() => {
                setCancellationHighlightId('');
                setNotificationTarget(null);
              }}
            />
          </div>
        </div>
      )}

      {showOverview && activeTab === 'day' && (
        <>
          <h2 className="h6 fw-semibold mb-3">Day-wise pending by subject</h2>
          {loading ? (
            <LoadingSpinner message="Loading overview..." />
          ) : overviewError ? (
            <div className="alert alert-danger" role="alert">
              Could not load the overview. {overviewError}{' '}
              <AsyncButton type="button" className="btn btn-sm btn-outline-danger" onClick={loadOverview}>Retry</AsyncButton>
            </div>
          ) : !overview?.subjects?.length ? (
            <div className="alert alert-light border">No scheduled sessions for this date.</div>
          ) : (
            overview.subjects.map((subject) => (
              <div key={subject.subjectId} className="card mb-3">
                <div className="card-header d-flex flex-wrap justify-content-between align-items-center gap-2">
                  <div>
                    <strong>{subject.subjectName}</strong>
                    <span className="text-muted small ms-2">({subject.subjectCode})</span>
                  </div>
                  <div className="d-flex align-items-center gap-2">
                    <span className={`badge ${subject.pendingSlots || subject.totalPending ? 'bg-warning text-dark' : 'bg-success'}`}>
                      {subject.pendingSlots ?? subject.totalPending ?? 0} pending
                    </span>
                    <AsyncButton
                      type="button"
                      className="btn btn-sm btn-primary"
                      onClick={() => openSpreadsheet({
                        subjectId: subject.subjectId,
                        title: `${subject.subjectName} — ${selectedDate}`,
                      })}
                    >
                      Open all slots
                    </AsyncButton>
                  </div>
                </div>
                <div className="table-responsive">
                  <table className="table table-sm mb-0">
                    <thead>
                      <tr>
                        <th>Trainer</th>
                        <th>Allotted slots</th>
                        <th>Pending</th>
                        <th>Status</th>
                        <th />
                      </tr>
                    </thead>
                    <tbody>
                      {subject.trainers.map((trainer) => {
                        const allotted = Number(
                          trainer.allottedSlots ?? trainer.totalSlots ?? 0
                        );
                        const pending = Number(trainer.pendingSlots ?? 0);
                        return (
                          <tr key={trainer.trainerId}>
                            <td>{trainer.trainerName}</td>
                            <td>{allotted}</td>
                            <td>{pending}</td>
                            <td>
                              <span className={`badge ${getTopicTrackerStatusBadgeClass(pending ? 'pending' : 'closed')}`}>
                                {pending ? 'Pending' : 'Closed'}
                              </span>
                            </td>
                            <td className="text-end">
                              <AsyncButton
                                type="button"
                                className="btn btn-sm btn-outline-primary"
                                onClick={() => openSpreadsheet({
                                  subjectId: subject.subjectId,
                                  trainerId: trainer.trainerId,
                                  title: `${trainer.trainerName} — ${subject.subjectName} — ${selectedDate}`,
                                })}
                              >
                                Open tracker
                              </AsyncButton>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </div>
            ))
          )}
        </>
      )}

      {!showOverview && canOpenOwnTracker && (
        <div className="card table-card">
          <div className="card-body">
            <div className="d-flex flex-wrap align-items-center justify-content-between gap-2 mb-3">
              <h2 className="h6 fw-semibold mb-0">My class-wise summary</h2>
            </div>
            <TopicTrackerClassSummaryTab
              mine
              refreshKey={summaryRefreshKey}
              showSubjectFilter={false}
              emptyMessage="No class coverage yet. Use Open my tracker to save closed sessions."
            />
          </div>
        </div>
      )}

      {spreadsheet && (
        <TopicTrackerSpreadsheet
          show
          date={spreadsheet.date}
          onDateChange={(date) => {
            setSelectedDate(date);
            setNotificationTarget(null);
            setSpreadsheet((current) => ({
              ...current,
              date,
              title: current.title?.replace(current.date, date),
              highlightEntryId: '',
              highlightScheduleId: '',
            }));
          }}
          subjectId={spreadsheet.subjectId}
          trainerId={spreadsheet.trainerId}
          title={spreadsheet.title}
          canCloseEntries
          highlightEntryId={spreadsheet.highlightEntryId || notificationTarget?.entryId}
          highlightScheduleId={spreadsheet.highlightScheduleId || notificationTarget?.scheduleId}
          onHighlightComplete={() => setNotificationTarget(null)}
          onClose={async () => {
            setSpreadsheet(null);
            setNotificationTarget(null);
            setSummaryRefreshKey((key) => key + 1);
            setPendingRefreshKey((key) => key + 1);
            if (showOverview && activeTab === 'day') await loadOverview();
          }}
        />
      )}

      {sheetModalOpen && (
        <TopicTrackerSheetSetupModal
          show
          initialUrl={sheetStatus?.spreadsheetUrl || ''}
          onClose={() => setSheetModalOpen(false)}
          onLinked={async () => {
            setSheetModalOpen(false);
            try {
              setSheetStatus(await getTopicTrackerSheetStatus());
            } catch (err) {
              showError(getErrorMessage(err));
            }
          }}
        />
      )}
    </>
  );
};

export default TopicTracker;
