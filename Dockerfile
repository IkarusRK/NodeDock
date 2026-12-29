FROM node:22-alpine

WORKDIR /app

COPY package.json config.example.json ./
COPY src ./src
COPY public ./public
COPY docs ./docs

EXPOSE 3847

CMD ["node", "src/server.js", "--demo"]
