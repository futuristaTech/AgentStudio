# Architecture

One FastAPI worker serves the browser UI, the built React editor and the authenticated API. A process lock protects the single scheduler. SQLite uses foreign keys, WAL and app/schema.sql for initialization. The database tracks local workflows, snapshots, identifiers and result metadata. Remote work is dispatched through app/hermes.py. Authentication and the optional OpenID Connect client live in app/settings.py. app/lifecycle.py owns cleanup transactions. app/artifacts.py handles local storage and the optional remote export contract.
