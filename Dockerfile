# Debian release pinned (trixie): a floating "slim" tag can move to a new Debian release,
# whose package names differ, and break `playwright install --with-deps` on an unrelated commit.
FROM python:3.12-slim-trixie AS base

WORKDIR /app

RUN addgroup --system app && adduser --system --ingroup app app

# Playwright's bundled Node driver needs libatomic.so.1, which python:3.12-slim lacks.
# It must be present before `playwright install` runs (--with-deps can't help: the driver itself fails to start).
RUN apt-get update \
    && apt-get install -y --no-install-recommends libatomic1 \
    && rm -rf /var/lib/apt/lists/*

COPY requirements-prod.txt .
RUN pip install --no-cache-dir -r requirements-prod.txt \
    && playwright install --with-deps chromium \
    && rm -rf /var/lib/apt/lists/*

# Playwright installs browsers to /root/.cache/ms-playwright as root.
# Make them accessible to the non-root app user at runtime.
ENV PLAYWRIGHT_BROWSERS_PATH=/opt/playwright-browsers
RUN mv /root/.cache/ms-playwright "$PLAYWRIGHT_BROWSERS_PATH" \
    && chmod -R o+rx "$PLAYWRIGHT_BROWSERS_PATH"

COPY backend/ backend/

RUN chown -R app:app /app
USER app

EXPOSE 8000

# Render and similar hosts set PORT; default 8000 for local Docker.
ENV PORT=8000
# --proxy-headers makes uvicorn trust X-Forwarded-For/-Proto from the peers listed in
# FORWARDED_ALLOW_IPS (comma-separated IPs/CIDRs, or "*"), so the rate limiter sees the real
# client IP instead of the platform proxy's. The default (127.0.0.1) trusts nobody, i.e. the
# headers are ignored until the deployment sets the variable to its proxy's address(es).
# `exec` keeps uvicorn as PID 1 so SIGTERM reaches it for a graceful shutdown.
CMD ["sh", "-c", "exec uvicorn backend.app.main:app --host 0.0.0.0 --port ${PORT} --no-access-log --proxy-headers --forwarded-allow-ips=${FORWARDED_ALLOW_IPS:-127.0.0.1}"]
