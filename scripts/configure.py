"""Generate private settings once, from the repository root."""
import getpass
import os
import secrets
from pathlib import Path

import yaml
from argon2 import PasswordHasher

if __name__ == '__main__':
    config = Path('config/config.yaml')
    if config.exists():
        raise SystemExit('Configuration already exists. Edit config/config.yaml.')
    settings = yaml.safe_load(config.with_name('config.example.yaml').read_text(encoding='utf8'))
    password = getpass.getpass('Admin password (12+ characters): ')
    if len(password) < 12 or password != getpass.getpass('Confirm password: '):
        raise SystemExit('Password too short or confirmation mismatch.')
    auth = settings['authentication']
    auth['local']['password_hash'] = PasswordHasher().hash(password)
    auth['session']['secret'] = secrets.token_urlsafe(48)
    with os.fdopen(os.open(config, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600), 'w') as stream:
        yaml.safe_dump(settings, stream, sort_keys=False)
    if hasattr(os,'geteuid') and os.geteuid()==0 and Path('/.dockerenv').exists():
        os.chown(config,10001,10001)
    print('Created config/config.yaml')
