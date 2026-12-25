"""Basic release hygiene. Does not replace a full history secret scan."""
import re
import subprocess
from pathlib import Path


def check():
    forbidden = {'local','projects','data','temp','logs','results','.venv','node_modules','__pycache__'}
    secret = re.compile(rb'-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----|gh[pousr]_[a-zA-Z0-9]{32,}|sk-[a-zA-Z0-9_-]{35,}|AKIA[A-Z0-9]{16}')
    names = subprocess.check_output(['git','ls-files','-z']).decode().split('\0')
    errors = []
    for name in filter(None,names):
        file = Path(name)
        if (file.is_symlink() or forbidden.intersection(file.parts)
                or file.name.startswith('.env') and file.name!='.env.example'
                or name=='config/config.yaml' or name.startswith('static/editor/')
                or file.suffix in {'.pem','.sqlite3','.db','.key','.log','.zip','.pyc'}):
            errors.append(name)
        elif secret.search(file.read_bytes()):
            errors.append(name)
    if errors:
        raise SystemExit('Review before publication: '+', '.join(errors))
    print('Checked', len(names)-1, 'tracked files.')


if __name__ == '__main__':
    check()
