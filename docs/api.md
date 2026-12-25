# Core API

Use the session cookie and send X-Studio-Request with value 1 for writes. Login accepts a JSON username and password. Launch endpoints also require an Idempotency-Key. The server returns 401 for unauthenticated access and 409 for conflicting operations.

| Method | Route | Effect |
|---|---|---|
| GET | /health | Public readiness |
| GET | /api/auth/options | Public sign-in mode |
| POST | /api/auth/login, /api/auth/logout | Start or end session |
| GET | /api/auth/google | Start Google sign-in |
| GET | /api/auth/me, /api/state | Session and workspace |
| POST | /api/connections/{id}/check | Verify services |
| POST | /api/inventory/sync | Refresh profiles |
| POST | /api/archive/{kind}/{id} | Archive locally |
| POST | /api/{kind}/{id}/restore | Restore locally |
| DELETE | /api/agents/{id} | Remove local profile |
| DELETE | /api/workflows/{id} | Optional history=true and files=true |
| DELETE | /api/executions/{id} | Optional files=true |
| POST | /api/executions/bulk-delete | JSON ids array and files boolean |
| GET | /api/artifacts | Include files retained after history deletion |
| GET | /api/executions/{id}/artifacts | List results |
| POST | /api/executions/{id}/artifacts/sync | Import results |
| GET | /api/executions/{id}/download | ZIP |
| GET | /api/artifacts/{id}/download | Download one file |
| DELETE | /api/artifacts/{id} | Delete local file |
