FROM node:22-alpine AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci
COPY . .
RUN npm run typecheck
RUN npm run build

FROM node:22-alpine AS runtime
WORKDIR /app
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev
COPY --from=build /app/.next ./.next
COPY --from=build /app/public ./public
COPY --from=build /app/app ./app
COPY --from=build /app/next.config.mjs ./next.config.mjs
COPY --from=build /app/engine ./engine
COPY --from=build /app/server ./server
COPY --from=build /app/migrations ./migrations
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=20s --retries=5 CMD wget -qO- http://127.0.0.1:3000/health || exit 1
CMD ["sh", "-c", "node --import tsx server/migrate.ts && node --import tsx server/seed.ts && node --import tsx server/main.ts"]
