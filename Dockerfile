# Render Free tier — Docker deployment with Puppeteer-downloaded Chrome
# Puppeteer Chrome is built for container environments (no crashpad/reporter)

FROM node:22-slim

# Install Chrome dependencies (without system Chrome)
RUN apt-get update && apt-get install -y \
    wget \
    gnupg \
    ca-certificates \
    fonts-liberation \
    libasound2 \
    libatk-bridge2.0-0 \
    libatk1.0-0 \
    libatspi2.0-0 \
    libcups2 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libgtk-3.0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    && rm -rf /var/lib/apt/lists/*

# Create app directory
WORKDIR /app

# Copy package files first (for cache)
COPY package*.json ./
COPY tsconfig.json ./

# Install dependencies (includes puppeteer)
RUN npm ci --legacy-peer-deps --include=dev

# Install Chrome via Puppeteer to cache directory
ENV PUPPETEER_CACHE_DIR=/opt/render/.cache/puppeteer
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=false
RUN mkdir -p /opt/render/.cache/puppeteer \
    && npx puppeteer browsers install chrome --path=/opt/render/.cache/puppeteer

# Puppeteer config — use Puppeteer-downloaded Chrome from cache
ENV PUPPETEER_CACHE_DIR=/opt/render/.cache/puppeteer
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=false
# Disable crashpad handler
ENV CHROME_CRASHPAD_PIPE_NAME=

# Copy source code
COPY src ./src
COPY .editorconfig eslint.config.js .prettierrc.cjs .prettierignore ./

# Build TypeScript
RUN npm run build

# Create non-root user for security with proper home directory and Chrome user data dir
RUN groupadd -r appgroup && useradd -r -g appgroup -m -d /home/appuser appuser \
    && mkdir -p /home/appuser/.config/google-chrome \
    && chown -R appuser:appgroup /app /home/appuser
ENV HOME=/home/appuser
USER appuser

# Expose port
EXPOSE 10000

# Health check
HEALTHCHECK --interval=30s --timeout=10s --start-period=10s --retries=3 \
    CMD wget --no-verbose --tries=1 --spider http://localhost:10000/api/health || exit 1

# Start the app
CMD ["node", "build/index.js"]