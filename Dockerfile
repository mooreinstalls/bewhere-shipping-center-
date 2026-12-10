FROM node:22-slim
ENV NODE_ENV=production TZ=America/New_York
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev
COPY . .
EXPOSE 3000
CMD ["node", "--no-warnings=ExperimentalWarning", "server.js"]
