# Sign-in

Local mode stores an Argon2id hash. Set local.username to the desired login. To replace the password, generate a fresh hash inside the container with `docker compose exec studio python -c "import getpass,argon2; print(argon2.PasswordHasher().hash(getpass.getpass()))"`. Update the private hash and rotate the session secret to invalidate existing cookies.

For Google OpenID Connect, register a web client with the exact callback URI `https://studio.example.com/api/auth/google/callback`. Replace the origin with application.public_url. Set authentication.google.client_id and client_secret. Add explicit lowercase allowed_emails or allowed_domains lists. Only verified matching emails are accepted. Each authorized identity has the same administrator privileges. Try both mode before switching to google.

Use HTTPS and session.secure_cookie in production. Preserve the public Host and forward the scheme from a trusted reverse proxy. Restrict access to configuration, backups and the Docker daemon.
