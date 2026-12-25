"""Provision only the managed local connection, preserving user-created links."""
from app.db import dump, now, uid
from app.hermes import validate_destination

def provision_connection(db, agent_url, dashboard_url):
    agent_url=validate_destination(agent_url)
    dashboard_url=validate_destination(dashboard_url)
    with db.connect() as tx:
        existing=tx.execute('SELECT * FROM connections WHERE name=? AND agent_url=?',('Hermes local',agent_url)).fetchone()
        if existing:
            # Migrate only known addresses emitted by earlier standalone deployments.
            if existing['dashboard_url'] not in ('http://backend:9119','http://hermes-dashboard:9119','http://hermes-dashboard:9120',dashboard_url):
                return
            if existing['dashboard_url']!=dashboard_url:
                tx.execute('UPDATE connections SET dashboard_url=?,health_json=?,updated_at=? WHERE id=?',
                    (dashboard_url,dump({}),now(),existing['id']))
                db.audit('connection.managed.update',existing['id'],db=tx)
        else:
            identifier=uid()
            db.insert('connections',dict(id=identifier,name='Hermes local',agent_url=agent_url,dashboard_url=dashboard_url,
                agent_secret_env='HERMES_API_KEY',dashboard_secret_env='HERMES_DASHBOARD_TOKEN',created_at=now(),updated_at=now()),tx)
            db.audit('connection.managed.create',identifier,db=tx)
