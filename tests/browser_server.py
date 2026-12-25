"""Isolated browser QA server. The UI labels this adapter as a test double."""
import os
import tempfile
from app.main import create_app
from tests.test_studio import FakeHermes

os.environ['STUDIO_PASSWORD']='browser-test-password-12345'
os.environ['STUDIO_SESSION_SECRET']='browser-test-secret-for-isolated-qa-only'
app=create_app(tempfile.mktemp(prefix='studio-browser-',suffix='.sqlite3'),FakeHermes)
