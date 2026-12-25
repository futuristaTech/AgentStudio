"""Version-checked agent and dashboard contracts. No arbitrary proxy endpoint."""
import json
import logging
import os
import re
from time import monotonic
from urllib.parse import quote, urlsplit
import httpx

logger = logging.getLogger('uvicorn.error.studio.hermes')

# Verified in Hermes 0.21.5: agent.skill_utils.ESSENTIAL_SKILLS.
ESSENTIAL_SKILLS = frozenset({'hermes-agent'})

class HermesError(Exception):
    def __init__(self, message: str, status: int = 502, uncertain: bool = False):
        super().__init__(message)
        self.status, self.uncertain = status, uncertain

def validate_destination(url: str):
    parsed = urlsplit(url)
    allowed = os.getenv('STUDIO_ALLOWED_ORIGINS', 'http://hermes:8642,http://hermes-dashboard:9120,http://backend:9119,http://backend:9120,http://127.0.0.1:9119').split(',')
    if url.rstrip('/') not in allowed or parsed.username or parsed.password or parsed.query or parsed.fragment:
        raise ValueError('Destination non autorisée. Configurer STUDIO_ALLOWED_ORIGINS côté serveur.')
    return url.rstrip('/')

def secret_name(name: str):
    if not re.fullmatch(r'HERMES_[A-Z0-9_]+', name):
        raise ValueError('Une référence de secret HERMES_* est requise.')
    return name

def github_source(source: str):
    # A path/ref is passed using the verified GitHub tree URL syntax, never CLI flags.
    p = urlsplit(source.strip())
    if p.scheme != 'https' or p.netloc != 'github.com' or p.query or p.fragment:
        raise ValueError('Utiliser un lien HTTPS github.com sans paramètres.')
    path=p.path.rstrip('/')
    # GitHub's file-view URL refers to the skill directory, not an installable file.
    if '/blob/' in path and path.endswith('/SKILL.md'):
        path=path.replace('/blob/','/tree/',1)[:-len('/SKILL.md')]
    if not re.fullmatch(r'/[\w.-]+/[\w.-]+(?:/tree/[\w./-]+)?', path) or '..' in path.split('/'):
        raise ValueError('Lien attendu : https://github.com/auteur/dépôt[/tree/référence/chemin]')
    return 'https://github.com'+path

def github_skill_url(source: str):
    """Hermes UrlSource accepts Markdown URLs, not GitHub tree-view pages."""
    parts=urlsplit(github_source(source)).path.strip('/').split('/')
    owner,repo=parts[:2]
    location='/'.join(parts[3:]) if len(parts)>2 else 'HEAD'
    return f'https://raw.githubusercontent.com/{owner}/{repo}/{location}/SKILL.md'

class Hermes:
    def __init__(self, connection: dict, transport=None, *, probe=False):
        self.probe = probe
        self.connection = connection
        self.transport = transport

    async def request(self, service: str, method: str, path: str, body=None, profile=None, key=None):
        c = self.connection
        if not c.get(f'{service}_url'):
            raise HermesError('Service Hermes non configuré.', 503)
        try:
            base = c[f'{service}_url'] if self.probe else validate_destination(c[f'{service}_url'])
        except ValueError:
            raise HermesError('Connexion désactivée côté serveur.', 503)
        secret = (c['api_key' if service=='agent' else 'dashboard_token'] if self.probe
                  else os.getenv(secret_name(c[f'{service}_secret_env']), ''))
        if not secret:
            raise HermesError(f'Secret serveur absent : {c[f"{service}_secret_env"]}', 503)
        headers = {'Authorization': f'Bearer {secret}'} if service == 'agent' else {'X-Hermes-Session-Token': secret}
        if key:
            headers['Idempotency-Key'] = key
        if profile is not None and service == 'agent':
            path = '/p/' + quote(profile, safe='') + path
        preview=service=='dashboard' and method=='GET' and path.startswith('/api/skills/hub/preview?')
        route = path.partition('?')[0]
        started = monotonic()
        try:
            timeout=httpx.Timeout(20,connect=5,read=50) if preview else int(os.getenv('STUDIO_TIMEOUT','20'))
            if self.probe:
                timeout = 8
            async with httpx.AsyncClient(timeout=timeout, follow_redirects=False, trust_env=False, transport=self.transport) as client:
                response = await client.request(method, base + path, headers=headers, json=body)
            logger.log(
                logging.WARNING if response.status_code >= 300 else logging.INFO,
                'hermes.http service=%s method=%s route=%s status=%s duration_ms=%.0f',
                service, method, route, response.status_code, (monotonic() - started) * 1000,
            )
            if response.status_code >= 300:
                # Do not echo remote responses: they can contain credentials or paths.
                raise HermesError(f'Hermes {service} : HTTP {response.status_code} sur {path.split("?")[0]}',
                    response.status_code if response.status_code in (401,403,404,409,422) else 502,
                    uncertain=method != 'GET' and response.status_code >= 500)
            return response.json()
        except httpx.ReadTimeout as exc:
            logger.warning('hermes.http service=%s method=%s route=%s error=ReadTimeout duration_ms=%.0f',
                service, method, route, (monotonic() - started) * 1000)
            if preview:
                raise HermesError('L’aperçu Hermes n’a pas répondu sous 50 secondes. Vérifier l’accès réseau du dashboard à GitHub puis recharger l’aperçu. Aucune installation demandée.',503) from exc
            raise HermesError(f'Hermes {service} indisponible ou réponse invalide (ReadTimeout).',503,uncertain=method!='GET') from exc
        except (httpx.HTTPError, ValueError) as exc:
            logger.warning('hermes.http service=%s method=%s route=%s error=%s duration_ms=%.0f',
                service, method, route, type(exc).__name__, (monotonic() - started) * 1000)
            raise HermesError(f'Hermes {service} indisponible ou réponse invalide ({type(exc).__name__}).',
                503, uncertain=method != 'GET') from exc

    async def health(self):
        health = await self.request('agent', 'GET', '/health')
        capabilities = await self.request('agent', 'GET', '/v1/capabilities')
        if not isinstance(health,dict) or not isinstance(capabilities,dict):
            raise HermesError('Réponse de santé ou de capacités invalide.')
        if health.get('version') != '0.21.5':
            raise HermesError('Version Hermes non validée : 0.21.5 requise.', 409)
        return dict(health=health, capabilities=capabilities)

    async def verify_profile(self, profile):
        # Availability AND authorization checked; never silently fall back to default.
        return await self.request('agent', 'GET', '/v1/capabilities', profile=profile)

    async def provision_profile_access(self, profile):
        """Only for newly created profiles: named routes require a local gateway key.

        Config-only cloning deliberately excludes channel credentials. Do not call
        this on imported profiles or in response to authentication failures.
        """
        if profile == 'default':
            raise HermesError('Le provisionnement est réservé aux nouveaux profils nommés.',409)
        name=secret_name(self.connection['agent_secret_env'])
        key=os.getenv(name,'')
        if len(key)<16:
            raise HermesError(f'Clé API serveur absente ou trop courte : {name}',503)
        result=await self.request('dashboard','PUT','/api/env',
            {'key':'API_SERVER_KEY','value':key,'profile':profile})
        if not isinstance(result,dict) or result.get('ok') is not True:
            raise HermesError('Hermes n’a pas confirmé la configuration d’accès API du nouveau profil.')

    async def submit(self, profile, body, key):
        result=await self.request('agent', 'POST', '/v1/runs', body, profile, key)
        if not isinstance(result,dict):
            raise HermesError('Réponse de soumission invalide. Réconciliation requise.',502,True)
        return result

    async def status(self, profile, remote_id):
        result=await self.request('agent', 'GET', '/v1/runs/' + quote(remote_id, safe=''), profile=profile)
        if not isinstance(result,dict) or not isinstance(result.get('status'),str):
            raise HermesError('État distant invalide ; aucune relance autorisée.')
        return result

    async def control(self, profile, remote_id, action, body):
        return await self.request('agent', 'POST', '/v1/runs/' + quote(remote_id, safe='') + '/' + action, body, profile)

    async def profiles(self):
        return await self.request('dashboard', 'GET', '/api/profiles')

    async def skills(self, profile):
        result = await self.request('dashboard', 'GET', '/api/skills?profile=' + quote(profile, safe=''))
        if isinstance(result, list):
            return [{**s, 'required': s.get('name') in ESSENTIAL_SKILLS} if isinstance(s, dict) else s for s in result]
        return result

    async def create_skill(self, profile, name, content, category=None):
        result=await self.request('dashboard','POST','/api/skills',
            {'name':name,'content':content,'category':category,'profile':profile})
        if not isinstance(result,dict) or result.get('success') is not True:
            raise HermesError('Hermes n’a pas confirmé la création de la compétence.')
        return result

    async def skill(self, profile, action, identifier, enabled=True):
        q = '&profile=' + quote(profile, safe='')
        if action == 'preview':
            return await self.request('dashboard', 'GET', '/api/skills/hub/preview?identifier=' + quote(github_skill_url(identifier), safe='') + q)
        if action == 'content':
            return await self.request('dashboard', 'GET', '/api/skills/content?name=' + quote(identifier, safe='') + q)
        if action == 'toggle':
            if identifier in ESSENTIAL_SKILLS and not enabled:
                raise HermesError('La compétence hermes-agent est obligatoire dans Hermes et ne peut pas être désactivée.',409)
            return await self.request('dashboard', 'PUT', '/api/skills/toggle', dict(name=identifier, enabled=enabled, profile=profile))
        payload = dict(profile=profile)
        payload['identifier' if action == 'install' else 'name'] = github_skill_url(identifier) if action == 'install' else identifier
        return await self.request('dashboard', 'POST', '/api/skills/hub/' + action, payload)

    async def events(self, profile, remote_id):
        """Live only: installed Hermes consumes a queue, has no Last-Event-ID replay."""
        c = self.connection
        base = validate_destination(c['agent_url'])
        key = os.getenv(secret_name(c['agent_secret_env']), '')
        if not key:
            raise HermesError('Secret agent absent.',503)
        path = '/p/' + quote(profile,safe='') + '/v1/runs/' + quote(remote_id,safe='') + '/events'
        started = monotonic()
        try:
            async with httpx.AsyncClient(timeout=httpx.Timeout(20,read=None),trust_env=False,transport=self.transport) as client:
                async with client.stream('GET',base+path,headers={'Authorization':'Bearer '+key}) as response:
                    logger.log(
                        logging.INFO if response.status_code == 200 else logging.WARNING,
                        'hermes.http service=agent method=GET route=%s status=%s duration_ms=%.0f',
                        path, response.status_code, (monotonic() - started) * 1000,
                    )
                    if response.status_code!=200:
                        raise HermesError(f'Flux Hermes indisponible : HTTP {response.status_code}')
                    lines=[]
                    async for line in response.aiter_lines():
                        if line.startswith('data:'):
                            lines.append(line[5:].lstrip())
                        elif not line and lines:
                            data='\n'.join(lines)
                            lines=[]
                            if data!='[DONE]':
                                yield json.loads(data)
        except (httpx.HTTPError,ValueError) as exc:
            logger.warning('hermes.stream route=%s error=%s duration_ms=%.0f',
                path, type(exc).__name__, (monotonic() - started) * 1000)
            raise HermesError('Flux Hermes interrompu ; réconciliation des états maintenue.') from exc
