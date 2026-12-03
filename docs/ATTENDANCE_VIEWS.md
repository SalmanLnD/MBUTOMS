# TOMS attendance views

Individual trainer accounts see their existing authorized attendance data in a
Monday-first monthly calendar under Trainers → Attendance. Each day shows the
computed OIF display, training/class hours, mock/preparation hours and named food
allowance selections. Leave, weekly-off, holiday and upcoming dates retain their
calendar context. The footer summarizes OIF days, training hours, mock hours and
the number of past/current dates with a food allowance marked.

Admins default to the trainer calendar and have a Trainer × date table / Trainer calendar toggle. The calendar lets
them select a trainer from the same authorized, searchable roster. Calendar views
are read-only; existing table controls handle edits and saving. Other management
roles retain the existing table view. Backend access rules are unchanged.

The calendar reads the existing trainer-grid response rather than raw attendance
documents, preserving computed values such as default OIFs and timetable hours.
On narrow screens its seven-column layout scrolls horizontally within the page.

The compact calendar groups date/OIF, training/mock hours and food into three
lines. Food uses B/L/D abbreviations with a legend and full accessible labels.
The Fit month control opens the existing attendance fullscreen mode with a
compact toolbar. A six-week month and its totals fit a 1314×600 desktop viewport
without calendar scrolling at the default browser zoom.

Verification: frontend `npm test`, `npm run build`, plus mocked browser checks of
admin switching and trainer selection, trainer default calendar and
mobile overflow. Unit coverage includes Monday alignment, leap years and month
boundaries.
