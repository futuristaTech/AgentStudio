# External Hermes

Set hermes.enabled to true. Provide the API base URL without /v1 and a server API key. Use HTTPS outside trusted local networks. The dashboard URL and dashboard session token are separate. A missing dashboard disables discovery, model management and profile edits. Explicit import can verify a known profile against the agent API.

Restart and check services in Settings. Opening Agents refreshes inventory. A removed local profile is excluded from discovery until explicitly imported again. The gateway must support scoped runs and idempotency. Project paths describe directories on the remote host. Studio does not mount those directories.

Use a separate Studio database when switching to an unrelated gateway to avoid associating local profile IDs with a different server. Disable hermes.enabled to revoke outbound access. See [exports](storage.md) for files.

## Web configuration

Open Settings → Connexion Hermes. Enter the gateway URL and API key, plus dashboard URL and token for discovery. Test before saving. Saving applies immediately and overrides YAML connection fields. Blank credential fields retain existing secrets only for unchanged addresses. Disabling preserves credentials and stops new launches. Web overrides are encrypted beside SQLite using the session secret. After rotating that secret, re-enter credentials. Changing the gateway URL while agents are linked is blocked. Studio does not start the remote server.
