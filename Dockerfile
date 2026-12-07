FROM node:22-alpine
WORKDIR /app
COPY package.json ./
RUN npm install --omit=dev --registry https://registry.npmjs.org
COPY src ./src
ENV NODE_ENV=production
EXPOSE 4000
CMD ["node", "src/server.js"]
