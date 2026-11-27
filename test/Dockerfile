FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
COPY test/asterisk.integration.mjs ./test/asterisk.integration.mjs
CMD ["node", "test/asterisk.integration.mjs"]
