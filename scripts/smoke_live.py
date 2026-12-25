"""Read-only public Studio checks. Never starts Hermes runs."""
import argparse
import getpass
import httpx

if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--url', default='http://127.0.0.1:3010')
    parser.add_argument('--user', default='admin')
    args = parser.parse_args()
    with httpx.Client(base_url=args.url,trust_env=False,headers={'X-Studio-Request':'1'}) as client:
        client.get('/health').raise_for_status()
        assert client.get('/api/state').status_code == 401
        if client.get('/api/auth/options').json()['mode'] != 'google':
            client.post('/api/login',json={'username':args.user,'password':getpass.getpass()}).raise_for_status()
            client.get('/api/state').raise_for_status()
            client.post('/api/logout').raise_for_status()
        print('Studio checks passed.')
