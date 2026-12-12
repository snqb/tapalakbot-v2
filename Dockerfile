FROM oven/bun:1.3.14 AS build
WORKDIR /app
COPY package.json bun.lock tsconfig.json ./
RUN bun install --frozen-lockfile --ignore-scripts
COPY app ./app
RUN bun run check && bun run test

FROM oven/bun:1.3.14
WORKDIR /app
COPY package.json bun.lock ./
RUN bun install --production --frozen-lockfile --ignore-scripts
COPY --from=build /app/app ./app
COPY --chmod=755 entrypoint.sh ./
RUN mkdir -p /data

ENV PORT=8080
ENV SESSION_DB_PATH=/data/tapalakbot-sessions.db
ENV MONITOR_DB_PATH=/data/tapalakbot-monitor.db
VOLUME ["/data"]
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD bun -e "if (!(await fetch('http://127.0.0.1:'+process.env.PORT+'/ready')).ok) process.exit(1)"
ENTRYPOINT ["/app/entrypoint.sh"]
CMD ["bun", "app/main.ts"]
