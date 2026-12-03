FROM node:22-bookworm-slim

RUN apt-get update && apt-get install -y --no-install-recommends fonts-dejavu-core && rm -rf /var/lib/apt/lists/*

WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY server.ts tsconfig.json* ./
COPY public ./public

ENV NODE_ENV=production PORT=3000
EXPOSE 3000
CMD ["npx", "-y", "tsx", "server.ts"]
