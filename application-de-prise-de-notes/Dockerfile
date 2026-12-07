FROM node:24-alpine
WORKDIR /app
ENV NODE_ENV=production
COPY package.json package-lock.json ./
RUN npm ci --omit=dev
COPY src ./src
COPY public ./public
COPY migrations ./migrations
EXPOSE 3000
CMD ["sh", "-c", "npm run migrate && npm run seed:admin && npm start"]
