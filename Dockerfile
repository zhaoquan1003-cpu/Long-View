FROM node:22-bookworm-slim AS base
WORKDIR /app

FROM base AS runtime
RUN sed -i 's#http://deb.debian.org/debian#http://mirrors.163.com/debian#g; s#http://deb.debian.org/debian-security#http://mirrors.163.com/debian-security#g; s#http://security.debian.org/debian-security#http://mirrors.163.com/debian-security#g' /etc/apt/sources.list.d/debian.sources /etc/apt/sources.list 2>/dev/null || true
RUN apt-get update -o Acquire::Retries=2 && apt-get install -y --no-install-recommends openssl ca-certificates && apt-get clean

FROM base AS build
ENV NEXT_TELEMETRY_DISABLED=1
COPY package.json package-lock.json ./
RUN npm ci --no-fund --no-audit
COPY . .
RUN npm run db:generate && npm run build

FROM runtime
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1
COPY --from=build --chown=node:node /app/.next ./.next
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build /app/package.json /app/tsconfig.json /app/prisma.config.ts /app/next.config.ts ./
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/src ./src
COPY --from=build /app/public ./public
USER node
EXPOSE 3000
CMD ["npm", "start"]
