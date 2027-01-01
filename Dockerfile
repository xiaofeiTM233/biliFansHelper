FROM node:24-slim AS panel-builder
WORKDIR /panel
COPY panel/package.json panel/package-lock.json ./
RUN npm ci
COPY panel/ ./
RUN npm run build

FROM python:3.12-slim
WORKDIR /app

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    TZ=Asia/Shanghai \
    FANS_MEDAL_HOST=0.0.0.0 \
    FANS_MEDAL_DATA_DIR=/app/data

RUN pip install --no-cache-dir \
    "fastapi>=0.115" \
    "uvicorn[standard]>=0.30" \
    "aiohttp>=3.9" \
    "pydantic>=2.7" \
    "loguru>=0.7" \
    "segno>=1.6"

COPY main.py ./
COPY src/ ./src/
COPY --from=panel-builder /panel/out ./panel/out

RUN mkdir -p /app/data
EXPOSE 5700

CMD ["python3", "main.py"]
