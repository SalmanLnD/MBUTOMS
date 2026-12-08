# AFH Attendance from HRMS

The separate `/afh-attendance` screen reads HRMS attendance from November 2026
through the current month, defaulting to the current month in India time.
Admins, managers and campus managers can access it. Trainers
continue marking attendance in HRMS; this integration performs no writes to
HRMS or to existing TOMS attendance collections.

Configure `ATTENDANCE_HRMS_EXPORT_URL` and `ATTENDANCE_SHARE_API_KEY` on the
backend host. The connector sends `X-API-Key` with `start` and `end` query
parameters, prohibits redirects, and expects `{ ok, start, end, count, records }`.
The screen uses trainers as rows and month dates as columns. Each cell displays
the HRMS status followed by punch-in and punch-out times in brackets. Non-binary
statuses such as leave and weekly off retain their source labels. Missing records
and dates not yet synced are distinct from absences. Duration and comments remain
available in the cell tooltip. Pending decisions remain visible there.

MBU membership is defined by an exact HRMS `associate_id` to TOMS trainer
`employeeId` match, restricted to trainers with `status: active`, excluding
resigned/relocated employment and bulk external replacements. Legacy active
records without an employment-status field are included. Names are not
used to guess identity. Archived, unavailable, resigned and relocated trainers
are excluded even when viewing historical months.
This assumes the current TOMS trainer directory is the MBU roster; if TOMS later
hosts multiple campuses, introduce an explicit campus mapping before expanding.
Unmatched trainers do not receive invented attendance records.

`GET /api/afh-attendance/snapshot?month=YYYY-MM` returns the entire current active
roster and saved attendance immediately, without contacting HRMS. A dedicated
`AfhAttendanceSnapshot` collection stores only filtered, allowlisted records per
date. Reads filter the saved records against the latest roster again. Active
legacy trainers without `employmentStatus` remain eligible; the roster is never
derived from the employees present in HRMS results.

The UI keeps a bounded in-memory copy per user session and month for instant
navigation. Database snapshots survive page refreshes, restarts and later visits.
It then retrieves daily fragments with two workers, newest first, only through
today, and refreshes 60 seconds after the previous cycle finishes. Successful
fragments update the saved copy and displayed cells; failures keep prior values.
The source timeout is 55 seconds with a 65-second browser request timeout, so slow
HRMS responses can complete without blocking the displayed saved data. Future
dates remain Upcoming. The displayed last update is the most recent successful
fragment, not a claim that every day is fresh. Failed dates are listed explicitly.
Background refresh runs while the screen is open, not as a scheduled job.

## Live discrepancies

The **Discrepancies** tab compares the saved AFH fragments with the computed
TOMS trainer attendance grid for the selected month. It follows the December 1–3
verification report: TOMS working means a nonempty OIF/IT value with type `oif`,
`week_off_oif` or `holiday_oif`; AFH Present means exact HRMS `Present` status.
WFH and OD also match TOMS working when punch-out minus punch-in is at least
8 hours; Permission requires at least 6 hours. Both valid same-day punches are
required (24-hour HH:mm[:ss] or 12-hour AM/PM); missing, invalid or reversed
punches do not qualify. The exported duration alone never substitutes for missing
punches. Source statuses remain unchanged. The daily summary keeps exact Present
matches and duration matches separate, and details show the calculated duration.
Incomplete and Leave remain distinct. Leave/Absent pairs do not
become discrepancies under this report's working-versus-Present definition.

Daily totals show working/Present counts, both, either-side differences, missing
AFH records and comparisons awaiting data. Details include employee ID, TOMS
display/type, HRMS status, punches, comments and each AFH date's sync timestamp.
Search, HRMS status and finding filters apply to details; daily totals cover the
full active AFH roster. Future dates are excluded. Unsynced AFH dates and missing
TOMS cells are awaiting data, never invented absences or matches.

The existing bounded eight-entry session/month memory also holds the last TOMS
grid and check time. Saved comparisons stay visible during refresh and on
failures. Each background/manual cycle reloads database AFH snapshots (including
scheduler updates), checks the current computed TOMS grid, then recomputes after
every successful AFH fragment. Failures display a warning and keep saved data.
On a browser reload, persisted AFH snapshots and a fresh computed TOMS read
rebuild the comparison. No attendance or HRMS records are changed by comparison.

## Daily HRMS regularization reminders

The backend scheduler starts checking at 18:00 Asia/Kolkata, independently of
whether AFH Attendance is open. It checks active MBU trainers for Absent,
Incomplete, or Present records with missing punch-in/out. Leave, holidays,
weekly offs, OD, WFH and explicit HRMS full-day approvals do not trigger reminders.

Before sending, it refreshes every date from November 1, 2026 through today,
using two daily-fragment workers. This catches retrospective changes to dates
previously marked complete, as well as corrected pending entries. HRMS delays
can delay delivery after 18:00. Failed dates are retried before sending, while
successful dates verified after today's 18:00 cutoff are reused on retry.
Pending candidate dates and today are refreshed again if they are more than five
minutes old before sending, so delayed retries do not send hours-old pending
entries. The same filtered cache is updated as this check runs.

Each active linked trainer account receives at most one inbox reminder per IST
date, containing all their verified pending dates and reasons, asking them to
regularize in HRMS. Device push is delivered through existing enabled TOMS push
subscriptions. Push contains a short summary; the full date list stays in the
notification inbox. Deterministic notification IDs prevent duplicates across
restarts or concurrent scheduler instances. The existing Node server must be
running at 18:00; a restart within the 18:00–19:00 window catches up for that day.
A job already started at 18:00 continues retries as needed. A late-night startup
waits until the next day's 18:00 instead of sending an unexpected late reminder.
No WhatsApp/email
delivery or HRMS write is involved.

Verification: `node --test tests/unit/afhAttendanceService.test.js` in backend;
`npm test` and `npm run build` in frontend.
