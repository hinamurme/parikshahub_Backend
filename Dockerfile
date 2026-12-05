# One image for every service, worker and simulator; the command picks the process.
FROM node:20-alpine
WORKDIR /app
RUN apk add --no-cache openssl
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY prisma ./prisma
RUN npx prisma generate
COPY src ./src
COPY scripts ./scripts
COPY tests ./tests
ENV NODE_ENV=production
USER node
CMD ["node", "src/app.js"]
