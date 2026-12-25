"""Read-only live validation. Never creates a run or changes Hermes resources."""
import asyncio
import json
import os
from pathlib import Path
import sys
sys.path.insert(0,str(Path(__file__).resolve().parent.parent))
from app.hermes import Hermes, HermesError

async def main():
    client=Hermes(dict(agent_url=os.getenv('HERMES_AGENT_URL','http://hermes:8642'),
        dashboard_url=os.getenv('HERMES_DASHBOARD_URL','http://hermes-dashboard:9120'),
        agent_secret_env='HERMES_API_KEY',dashboard_secret_env='HERMES_DASHBOARD_TOKEN'))
    result={}
    for label,call in [('agent',client.health),('dashboard_profiles',client.profiles),
        ('dashboard_skills',lambda:client.skills('default')),
        ('kanban',lambda:client.request('dashboard','GET','/api/plugins/kanban/orchestration'))]:
        try:
            data=await call()
            result[label]={'available':True}
            if label=='agent':
                result[label]['version']=data['health'].get('version')
                result[label]['features']=data['capabilities'].get('features')
        except HermesError as exc:
            result[label]={'available':False,'error':str(exc)}
    print(json.dumps(result,ensure_ascii=False,indent=2))

asyncio.run(main())
