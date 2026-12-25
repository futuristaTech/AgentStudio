"""Isolated browser fixture: python -m tests.assistant_browser_server (never real Hermes)."""
import json
import os
import tempfile
from app.main import create_app
from tests.test_studio import FakeHermes


class BrowserHermes(FakeHermes):
    async def submit(self, profile, body, key):
        result=await super().submit(profile,body,key)
        agent=app.state.db.one('SELECT * FROM agents WHERE profile=?',(profile,))
        create='test-création' in body['input']
        target='new-browser-expert' if create else agent['id']
        action=({'kind':'create','id':target,'source_agent_id':agent['id'],'profile':'browser-expert',
                 'name':'Expert navigateur','description':'Expert de test','instructions':'Mission spécialisée de test.',
                 'reason':'Compétence métier absente.'} if create else
                {'kind':'update','id':'improve-browser','agent_id':target,
                 'instructions':'Mission améliorée et règles conservées.','reason':'Vérifier les sources.'})
        output={'summary':'Proposition du double de test navigateur',
                'workflow':{'name':'Workflow spécialisé','steps':[
                    {'id':'expert','name':'Expertise','agent_id':target,'instructions':'Analyser les données'}]},
                'agent_proposals':[action],
                'skill_requirements':[{'name':'browser-skill','target_agent_id':target,
                                      'reason':'Capacité nécessaire au test'}] if create else []}
        self.snapshots[result['run_id']].update(status='completed',output=json.dumps(output))
        return result


if __name__=='__main__':
    import uvicorn
    os.environ['STUDIO_PASSWORD']='browser-test-password-12345'
    os.environ['STUDIO_SESSION_SECRET']='browser-test-secret-long-enough'
    with tempfile.TemporaryDirectory(prefix='hermes-assistant-browser-') as directory:
        app=create_app(directory+'/studio.sqlite3',BrowserHermes,start_scheduler=False)
        uvicorn.run(app,host='127.0.0.1',port=3018,log_level='warning')
