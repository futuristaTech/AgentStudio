from app.bootstrap import provision_connection
from app.db import Database, now

def test_managed_connection_migrates_known_address_preserving_identity(tmp_path):
    db=Database(str(tmp_path/'studio.sqlite3'))
    db.insert('connections',dict(id='stable-id',name='Hermes local',agent_url='http://hermes:8642',dashboard_url='http://backend:9119',
        agent_secret_env='HERMES_API_KEY',dashboard_secret_env='HERMES_DASHBOARD_TOKEN',health_json='{"old":true}',created_at=now(),updated_at=now()))
    provision_connection(db,'http://hermes:8642','http://hermes-dashboard:9120')
    provision_connection(db,'http://hermes:8642','http://hermes-dashboard:9120')
    rows=db.rows('SELECT * FROM connections')
    assert len(rows)==1 and rows[0]['id']=='stable-id'
    assert rows[0]['dashboard_url']=='http://hermes-dashboard:9120'
    assert rows[0]['health_json']=='{}'
    assert len(db.rows('SELECT * FROM audit'))==1

def test_managed_connection_does_not_replace_custom_dashboard(tmp_path):
    db=Database(str(tmp_path/'studio.sqlite3'))
    db.insert('connections',dict(id='custom',name='Hermes local',agent_url='http://hermes:8642',dashboard_url='http://private-custom:9119',
        agent_secret_env='HERMES_API_KEY',dashboard_secret_env='HERMES_DASHBOARD_TOKEN',created_at=now(),updated_at=now()))
    provision_connection(db,'http://hermes:8642','http://hermes-dashboard:9120')
    assert db.one('SELECT * FROM connections')['dashboard_url']=='http://private-custom:9119'
