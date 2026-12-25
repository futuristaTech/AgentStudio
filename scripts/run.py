"""Load workspace configuration without a shell, then run one worker."""
import argparse
import os
from pathlib import Path
import sys

ROOT=Path(__file__).resolve().parent.parent
parser=argparse.ArgumentParser()
parser.add_argument('--port',type=int,default=3010)
parser.add_argument('--host',default='127.0.0.1')
args=parser.parse_args()
os.environ['STUDIO_CONFIG']=str(ROOT/'config'/'config.yaml')
os.chdir(ROOT)
sys.path.insert(0,str(ROOT))
import uvicorn
uvicorn.run('app.main:create_app',factory=True,host=args.host,port=args.port,workers=1)
