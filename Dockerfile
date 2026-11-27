FROM node:24-alpine
WORKDIR /app
COPY package.json ./
COPY server ./server
COPY public ./public
RUN mkdir -p /app/data && chown -R node:node /app
USER node
ENV APP_HOST=0.0.0.0 LAB_MODE=live
EXPOSE 3000
CMD ["node", "server/index.mjs"]
