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
# This image runs the all-in-one app.js process, so use its in-process event
# dispatcher unless the deployment explicitly supplies a broker. Docker Compose
# overrides this with EVENT_TRANSPORT=rabbitmq for the multi-container setup.
ENV EVENT_TRANSPORT=inline
USER node
CMD ["node", "src/app.js"]
