# Configuration

Use [config.example.yaml](../config/config.example.yaml) as the reference. Never commit config.yaml. Restart Studio after editing it. The public Compose reads /config/config.yaml and uses /data/studio.sqlite3. Server-side string settings may refer to a variable using `${VARIABLE}` when explicitly passed to the container. The host .env is used for Compose interpolation only.

- application.public_url must match the browser origin.
- authentication.mode accepts local, google or both. Session lifetime is in hours.
- hermes.enabled activates the managed connection. Secrets are server-side only. Automatic inventory sync runs at sync_interval_seconds, with a minimum interval of 30 seconds.
- storage.results_path is the container path. Set STUDIO_RESULTS_PATH on the host for a bind mount. Keep the two paths aligned with the Compose mount.
- storage.retention_days and history.retention_days are independent. Zero keeps data indefinitely. Positive values permanently remove older records during maintenance.
- workflows.preview_lines changes the collapsed description height.
