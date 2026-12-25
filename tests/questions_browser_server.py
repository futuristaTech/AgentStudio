"""Isolated browser fixture for live activity and questions: python -m tests.questions_browser_server (never real Hermes).

The double streams public and private events, then ends the run. A first run asks a
question with the Studio convention; a run resumed in its session finishes the work.
"""
import asyncio
import json
import os
import tempfile
import time
from app.activity import QUESTION_OPEN, QUESTION_CLOSE
from app.main import create_app
from tests.test_studio import FakeHermes

def asking():
    return ('J’ai vérifié la page d’accueil.\n' + QUESTION_OPEN + '\n' +
            json.dumps({'question': 'Quelle couleur pour le menu ?', 'choices': ['Bleu', 'Vert']}, ensure_ascii=False) + '\n' + QUESTION_CLOSE)

class BrowserHermes(FakeHermes):
    plans = {}

    async def submit(self, profile, body, key):
        result = await super().submit(profile, body, key)
        remote, text = result['run_id'], body['input']
        if remote in self.plans:
            return result
        if 'te pose une question' in text:
            # Consultation of a responder agent: no stream is followed, it answers at once.
            failed = 'ÉCHEC-RÉPONDANT' in text
            self.snapshots[remote].update(status='failed' if failed else 'completed', error='double' if failed else None,
                                          output=None if failed else 'Utilise le bleu de la charte graphique.')
            self.plans[remote] = []
            return result
        if body.get('session_id'):
            final, events = 'Menu bleu appliqué sur desktop et mobile.', [
                {'event': 'message.interim', 'text': 'Réponse reçue, je reprends le travail.'},
                {'event': 'tool.started', 'tool': 'write_file', 'preview': 'src/menu.css'},
                {'event': 'tool.completed', 'tool': 'write_file', 'duration': 0.4}]
        elif 'CAPTURE-VISION' in text:
            final, events = 'FAQ : Comment réserver ? Par téléphone.', [
                {'event': 'message.interim', 'text': 'Le menu est-il lisible ? Je vérifie avec la capture.'},
                {'event': 'tool.started', 'tool': 'vision_analyze', 'preview': '{"question": "Que montre cette capture ?"}'},
                {'event': 'tool.completed', 'tool': 'vision_analyze', 'duration': 1.2, 'preview': 'Un menu lisible ?'}]
        else:
            final, events = asking(), [
                {'event': 'reasoning.available', 'text': 'PENSÉE PRIVÉE du modèle'},
                {'event': 'message.delta', 'delta': 'Acc'},
                {'event': 'message.interim', 'text': 'Accordéon correct. Maintenant le mobile.'},
                {'event': 'tool.started', 'tool': 'mcp__terminal', 'preview': 'export API_KEY=sk-abcdefghijklmnop && npm test'},
                {'event': 'tool.completed', 'tool': 'mcp__terminal', 'duration': 3.31, 'preview': 'Tests réussis : 12'}]
        self.plans[remote] = events + [{'event': 'run.completed', '_final': final}]
        return result

    async def events(self, profile, remote):
        for event in self.plans.get(remote, []):
            await asyncio.sleep(0.5)
            if '_final' in event:
                self.snapshots[remote].update(status='completed', output=event['_final'])
                event = {'event': 'run.completed'}
            yield {**event, 'run_id': remote, 'timestamp': time.time()}

if __name__ == '__main__':
    import uvicorn
    os.environ['STUDIO_PASSWORD'] = 'browser-test-password-12345'
    os.environ['STUDIO_SESSION_SECRET'] = 'browser-test-secret-for-isolated-qa-only'
    with tempfile.TemporaryDirectory(prefix='studio-questions-browser-') as directory:
        app = create_app(directory + '/studio.sqlite3', BrowserHermes)
        uvicorn.run(app, host='0.0.0.0', port=3012, log_level='warning')
