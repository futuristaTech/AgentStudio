# Installation

Use Docker Compose v2 with Linux containers. Run the initial setup in the [README](../README.md). The root initializer writes only the private configuration. The server runs as UID 10001. In a Linux bind mount, allow UID 10001 to traverse the config folder and read config.yaml. Use an administrator account on the host when editing it.

The application listens on the loopback interface by default. Change STUDIO_PORT or STUDIO_HOST in .env to change the binding, then recreate the container. Inspect readiness with `docker compose ps` and `curl http://localhost:3010/health`.

The database lives in studio-data and downloads in studio-results. Stop Studio before copying both volumes and the private configuration. Restore them together. Test restores on a separate Compose project. Version 1 accepts only a new database or an existing version 1 database.
