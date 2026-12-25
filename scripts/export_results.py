"""Optional read-only companion on the Hermes host, served behind HTTPS."""
import os
import secrets
from pathlib import Path

from fastapi import FastAPI, Header, HTTPException
from fastapi.responses import FileResponse

app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None)


@app.get('/runs/{run_id}/results.zip')
def results(run_id: str, authorization: str = Header(default='')):
    token = os.environ.get('STUDIO_EXPORT_TOKEN','')
    if len(token)<32 or not secrets.compare_digest(authorization.encode(), ('Bearer '+token).encode()):
        raise HTTPException(401)
    root = Path(os.environ['STUDIO_EXPORT_ROOT']).resolve(strict=True)
    target = root / (run_id+'.zip')
    if target.resolve() != target or target.parent != root or not target.is_file():
        raise HTTPException(404)
    return FileResponse(target,filename='results.zip',media_type='application/zip')
