import asyncio
import json
import httpx
import pytest
from app.hermes import Hermes, HermesError, github_skill_url

@pytest.mark.parametrize('source,expected',[
    ('https://github.com/jakubkrehel/skills/tree/main/skills/better-interface','https://raw.githubusercontent.com/jakubkrehel/skills/main/skills/better-interface/SKILL.md'),
    ('https://github.com/jakubkrehel/skills/blob/main/skills/better-interface/SKILL.md','https://raw.githubusercontent.com/jakubkrehel/skills/main/skills/better-interface/SKILL.md'),
    ('https://github.com/a/b','https://raw.githubusercontent.com/a/b/HEAD/SKILL.md'),
    ('https://github.com/a/b/tree/012345/path/to/skill/','https://raw.githubusercontent.com/a/b/012345/path/to/skill/SKILL.md'),
])
def test_preview_and_install_use_same_native_markdown_source(monkeypatch,source,expected):
    assert github_skill_url(source)==expected
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-dashboard-token')
    requests=[]
    def handler(request):
        requests.append(request)
        return httpx.Response(200,json={'name':'test-skill','skill_md':'# Skill'})
    client=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    asyncio.run(client.skill('developpeur','preview',source))
    asyncio.run(client.skill('developpeur','install',source))
    assert requests[0].url.params['identifier']==expected
    assert requests[0].url.params['profile']=='developpeur'
    assert requests[0].extensions['timeout']['read']==50
    assert json.loads(requests[1].content)=={'identifier':expected,'profile':'developpeur'}
    assert requests[1].extensions['timeout']['read']==20

def test_preview_timeout_is_actionable_and_does_not_claim_installation(monkeypatch):
    monkeypatch.setenv('HERMES_DASHBOARD_TOKEN','test-dashboard-token')
    def handler(request):
        raise httpx.ReadTimeout('SECRET',request=request)
    client=Hermes({'dashboard_url':'http://hermes-dashboard:9120','dashboard_secret_env':'HERMES_DASHBOARD_TOKEN'},httpx.MockTransport(handler))
    with pytest.raises(HermesError) as error:
        asyncio.run(client.skill('developpeur','preview','https://github.com/a/b/tree/main/skill'))
    assert '50 secondes' in str(error.value)
    assert 'Aucune installation demandée' in str(error.value)
    assert 'SECRET' not in str(error.value)
    assert error.value.uncertain is False
