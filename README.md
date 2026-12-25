# Agent Studio

[Français](README.fr.md) · [Configuration](docs/configuration.md) · [Hermes](docs/hermes.md) · [API](docs/api.md)

A self-hosted, single-administrator workspace for projects, visual workflows and agent runs. The web application starts without Hermes. Connect a Hermes gateway to run agents. A dashboard is optional for execution and required for profile discovery and management.

See the [French configuration reference](docs/configuration.fr.md) for all YAML options, credentials and troubleshooting.

## Install with Docker Compose

From the repository root, run the first two commands once. Enter a new admin password twice. The initializer refuses to overwrite an existing configuration.

```sh
docker compose build
docker run --rm -it --user 0 -v ./config:/app/config agent-studio-studio python scripts/configure.py
docker compose up -d
```

Open [localhost on port 3010](http://localhost:3010) and sign in as **admin**. Use `docker compose up -d --build` after source changes. Stop with `docker compose down`. Keep both named volumes and your private configuration. Never use a pre-release database with this schema.

## Test local Hermes connectivity

**The Hermes API must be reachable from the `studio` container to run agents.** Profiles and Kanban also require the dashboard. Inside Studio, `localhost` refers to Studio itself.

For local Docker Compose tests, check that Studio, Hermes and the dashboard share a Docker network. In this example, Studio creates `agent-studio_default` on startup and the Hermes project joins it as an external network. Use `http://hermes:8642` for the API and `http://hermes-dashboard:9120` for the internal dashboard relay. Adjust the host and port if you run without this relay.

From the repository root, list network members and check both ports from Studio.

```sh
docker network inspect agent-studio_default --format '{{range .Containers}}{{println .Name}}{{end}}'
docker compose exec -T studio python - <<'PY'
import socket
for host, port in [('hermes', 8642), ('hermes-dashboard', 9120)]:
    with socket.create_connection((host, port), timeout=5):
        print(f'{host}:{port} OK')
PY
```

The first command should list all three containers. Once both ports report `OK`, run the Hermes connection test in Studio settings to verify credentials and API responses.

**For independent Compose projects**, run `docker network create studio-hermes` once. Declare the network in both Compose files with `external: true` and `name: studio-hermes`, then attach all three services to it. Either project can start first, and communication requires no published Hermes ports. Replace `agent-studio_default` with `studio-hermes` in the network check above.

## Guides

- [Installation and persistence](docs/installation.md)
- [Authentication](docs/authentication.md)
- [Workflow lifecycle](docs/workflows.md)
- [Results and export bridge](docs/storage.md)
- [Architecture](docs/architecture.md)
- [Contributing](CONTRIBUTING.md) and [security](SECURITY.md)

Only expose the service over HTTPS. Anyone allowed to sign in has full administrator privileges.
