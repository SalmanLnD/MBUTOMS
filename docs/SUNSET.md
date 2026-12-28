# TOMS retirement · 28 December 2026

The production HTML now loads frontend/src/sunset/main.jsx for all SPA links.
The original frontend/src/main.jsx, App.jsx, page modules and providers remain
intact. The farewell uses Sallu’s archived artwork and the new wedding
illustration. The QR and directions link use the same Google Maps place ID.

The API entrypoint runs sunsetApp.js. The health probe returns 200 and the
retired endpoints return 410. It does not connect to MongoDB or launch jobs.
The normal backend/app.js remains intact, with its original boot sequence
preserved in backend/operationalServer.js. The old push worker is preserved
in frontend/src/sunset/previous-worker.js outside the published folder.

To restore TOMS for a future use, revert the sunset commit after reviewing the
environment and access controls. The Render shutdown is separate from the code.
