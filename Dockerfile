FROM node:22-slim AS editor
WORKDIR /build/frontend
COPY frontend/package.json frontend/package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY frontend/ ./
RUN npm run build

FROM python:3.12-slim
ENV PYTHONDONTWRITEBYTECODE=1 PYTHONUNBUFFERED=1
WORKDIR /app
COPY requirements.txt requirements.lock ./
RUN pip install --no-cache-dir -r requirements.lock && useradd -u 10001 -m studio && mkdir /data /results && chown studio:studio /data /results
COPY scripts/configure.py ./scripts/configure.py
COPY --chown=studio:studio app ./app
COPY --chown=studio:studio static ./static
COPY --from=editor --chown=studio:studio /build/static/editor ./static/editor
USER studio
EXPOSE 8000
CMD ["uvicorn","app.main:create_app","--factory","--host","0.0.0.0","--port","8000","--workers","1"]
