FROM node:22-bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends python3 python3-venv \
    && rm -rf /var/lib/apt/lists/*
RUN python3 -m venv /opt/face && /opt/face/bin/pip install --no-cache-dir opencv-python-headless==4.12.0.88 numpy==2.2.6
ENV BIOMETRIC_PYTHON=/opt/face/bin/python
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY models ./models
USER node
CMD ["npm", "start"]
