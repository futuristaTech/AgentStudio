import os
import re
from pathlib import Path
from urllib.parse import urlsplit

import yaml
from argon2 import PasswordHasher
from argon2.exceptions import VerificationError
from authlib.integrations.starlette_client import OAuth, OAuthError
from fastapi import HTTPException, Request
from starlette.middleware.sessions import SessionMiddleware


def load():
    filename = os.getenv('STUDIO_CONFIG')
    if not filename:
        return {}
    settings = yaml.safe_load(Path(filename).read_text(encoding='utf8'))
    def expand(value):
        if isinstance(value, dict):
            return {k: expand(v) for k, v in value.items()}
        if isinstance(value, str) and re.fullmatch(r'\$\{[A-Z_0-9]+\}', value):
            return os.getenv(value[2:-1], '')
        return value
    settings = expand(settings)
    auth = settings['authentication']
    mode = auth['mode']
    if mode not in ('local', 'google', 'both') or len(auth['session']['secret']) < 32:
        raise RuntimeError('Invalid authentication mode or session secret.')
    if mode != 'google' and (not auth['local'].get('username') or not auth['local']['password_hash'].startswith('$argon2id$')):
        raise RuntimeError('Configure an Argon2id password hash.')
    h = settings.get('hermes', {})
    for section, key in [('storage','max_file_size_mb'),('storage','max_execution_size_mb'),
                         ('workflows','preview_lines'),('hermes','timeout_seconds')]:
        if int(settings.get(section,{}).get(key,1)) < 1:
            raise RuntimeError(f'Invalid {section}.{key}')
    urls = []
    if h.get('enabled'):
        if h.get('export_url') and len(h.get('export_token','')) < 32:
            raise RuntimeError('Use a dedicated export token of at least 32 characters.')
        if not h.get('agent_url') or not h.get('api_key'):
            raise RuntimeError('Configure Hermes Agent URL and API key.')
        for field in ('agent_url', 'dashboard_url'):
            url = h.get(field, '').rstrip('/')
            if not url and field == 'dashboard_url':
                continue
            parsed = urlsplit(url)
            if parsed.scheme not in ('http','https') or not parsed.hostname or parsed.username or parsed.query or parsed.fragment or ',' in url:
                raise RuntimeError('Invalid Hermes URL')
            urls.append(url)
        os.environ['HERMES_API_KEY'] = h.get('api_key', '')
        os.environ['HERMES_DASHBOARD_TOKEN'] = h.get('dashboard_token', '')
        os.environ['STUDIO_TIMEOUT'] = str(int(h.get('timeout_seconds', 60)))
    os.environ['STUDIO_ALLOWED_ORIGINS'] = ','.join(urls)
    return settings


def check_password(auth, username, password):
    if auth.get('mode') == 'google':
        return False
    local = auth['local']
    try:
        return PasswordHasher().verify(local['password_hash'], password) and username == local['username']
    except (VerificationError, ValueError):
        return False


def install_google(app, settings, issue):
    auth = settings['authentication']
    google = auth['google']
    emails = {s.lower() for s in google.get('allowed_emails', [])}
    domains = {s.lower() for s in google.get('allowed_domains', [])}
    if not (emails or domains) or not google['client_id'] or not google['client_secret']:
        raise RuntimeError('Configure Google credentials and an explicit allowlist.')
    app.add_middleware(SessionMiddleware, secret_key=auth['session']['secret'],
                       session_cookie='studio_oidc', max_age=600, https_only=auth['session'].get('secure_cookie', False))
    client = OAuth().register('google', client_id=google['client_id'], client_secret=google['client_secret'],
        server_metadata_url='https://accounts.google.com/.well-known/openid-configuration',
        client_kwargs={'scope': 'openid email'})
    callback = settings['application']['public_url'].rstrip('/') + '/api/auth/google/callback'

    @app.get('/api/auth/google')
    async def start(request: Request):
        return await client.authorize_redirect(request, callback)

    @app.get('/api/auth/google/callback')
    async def finish(request: Request):
        try:
            token = await client.authorize_access_token(request)
        except OAuthError:
            raise HTTPException(401, 'Google authentication failed.')
        user = token.get('userinfo', {})
        email = user.get('email', '').lower()
        if user.get('email_verified') is not True or not email or (
            email not in emails and email.rpartition('@')[2] not in domains
        ):
            raise HTTPException(403, 'Compte Google non autorisé.')
        request.session.clear()
        return issue(True)
