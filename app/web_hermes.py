"""One administrator-managed gateway. Web overrides live beside SQLite."""
import base64
import hashlib
import json
import os
import tempfile
from pathlib import Path
from urllib.parse import urlsplit

from cryptography.fernet import Fernet, InvalidToken
from fastapi import HTTPException
from pydantic import BaseModel, ConfigDict, Field

from app.db import now
from app.hermes import Hermes, HermesError


class Gateway(BaseModel):
    model_config = ConfigDict(extra='forbid', str_strip_whitespace=True)
    name: str = Field(default='Hermes', min_length=1, max_length=100)
    agent_url: str = Field(max_length=1024)
    dashboard_url: str = Field(default='', max_length=1024)
    api_key: str = Field(default='', max_length=8192)
    dashboard_token: str = Field(default='', max_length=8192)
    auto_sync: bool = False


def endpoint(value):
    value = value.rstrip('/')
    try:
        url = urlsplit(value)
        valid = (url.scheme in ('http','https') and url.hostname and url.username is None
                 and not url.query and not url.fragment and url.port != 0
                 and not any(c in value for c in ',\\?#') and not any(c.isspace() for c in value))
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(422,'URL HTTP ou HTTPS attendue, sans identifiants ni paramètres.')
    return value


def install_gateway(app, db, settings, signing_key):
    current = settings.setdefault('hermes', {})
    path = Path(db.path).with_name(Path(db.path).name+'.hermes.enc')
    cipher = Fernet(base64.urlsafe_b64encode(hashlib.sha256(b'studio-gateway-v1'+signing_key).digest()))
    if path.exists():
        try:
            current.update(json.loads(cipher.decrypt(path.read_bytes())))
        except InvalidToken:
            # Rotating the session secret invalidates stored credentials.
            current.clear()
            current['enabled'] = False

    def apply():
        active = current.get('enabled',False)
        os.environ['STUDIO_ALLOWED_ORIGINS'] = ','.join(current[k].rstrip('/') for k in
            ('agent_url','dashboard_url') if current.get(k)) if active else ''
        for key, env in [('api_key','HERMES_API_KEY'),('dashboard_token','HERMES_DASHBOARD_TOKEN')]:
            os.environ[env] = current.get(key,'') if active else ''

    apply()

    def candidate(body):
        values = body.model_dump()
        for field, secret in [('agent_url','api_key'),('dashboard_url','dashboard_token')]:
            if field == 'dashboard_url' and not values[field]:
                values[secret] = ''
                continue
            url = values[field] = endpoint(values[field])
            if not values[secret] and url == current.get(field,'').rstrip('/'):
                values[secret] = current.get(secret,'')
            if not values[secret] or not values[secret].isascii() or not values[secret].isprintable():
                raise HTTPException(422,'Saisissez la clé API ou le jeton correspondant à chaque adresse.')
        return dict(values,enabled=True)

    def store(values):
        with tempfile.NamedTemporaryFile(dir=path.parent,delete=False) as tmp:
            tmp.write(cipher.encrypt(json.dumps(values).encode()))
        try:
            os.replace(tmp.name,path)
        finally:
            Path(tmp.name).unlink(missing_ok=True)
        current.update(values)
        apply()

    @app.get('/api/settings/hermes')
    async def read():
        return dict(name=current.get('name','Hermes'),enabled=current.get('enabled',False),
                    agent_url=current.get('agent_url',''),dashboard_url=current.get('dashboard_url',''),
                    has_key=bool(current.get('api_key')),has_token=bool(current.get('dashboard_token')),
                    auto_sync=current.get('auto_sync',False))

    @app.post('/api/settings/hermes/test')
    async def test(body: Gateway):
        values = candidate(body)
        client = Hermes(values,probe=True)
        try:
            await client.health()
            if values['dashboard_url']:
                await client.profiles()
        except HermesError as exc:
            raise HTTPException(502,str(exc))
        return {'ok':True}

    @app.put('/api/settings/hermes')
    async def save(body: Gateway):
        values = candidate(body)
        old = db.one("SELECT agent_url FROM connections WHERE id='configured'")
        if old and old['agent_url'] != values['agent_url'] and db.one(
                "SELECT 1 FROM agents WHERE connection_id='configured'"):
            raise HTTPException(409,'Des agents sont liés à cette API. Retirez-les avant de changer de serveur.')
        with db.connect() as tx:
            tx.execute("""INSERT INTO connections(id,name,agent_url,dashboard_url,agent_secret_env,
                dashboard_secret_env,created_at,updated_at)
                VALUES('configured',?,?,?,'HERMES_API_KEY','HERMES_DASHBOARD_TOKEN',?,?)
                ON CONFLICT(id) DO UPDATE SET name=excluded.name,agent_url=excluded.agent_url,
                dashboard_url=excluded.dashboard_url,health_json='{}',updated_at=excluded.updated_at""",
                (values['name'],values['agent_url'],values['dashboard_url'],now(),now()))
            db.audit('connection.configure','configured',db=tx)
            store(values)
        return await read()

    @app.delete('/api/settings/hermes')
    async def disable():
        store({**{k:current[k] for k in Gateway.model_fields if k in current},'enabled':False})
        db.audit('connection.disable','configured')
        return await read()
