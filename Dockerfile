# Render Free tier — Docker deployment with system Chrome + Puppeteer cache
# System Chrome (google-chrome-stable) has better container compatibility than Puppeteer-downloaded Chrome

FROM node:22-slim

# Install Chrome dependencies + system Chrome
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
    libgtk-3-0 \
    libnspr4 \
    libnss3 \
    libx11-xcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    xdg-utils \
    && wget -q -O - https://dl.google.com/linux/linux_signing_key.pub | gpg --dearmor -o /usr/share/keyrings/google-chrome.gpg \
    && echo "deb [arch=amd64 signed-by=/usr/share/keyrings/google-chrome.gpg] http://dl.google.com/linux/chrome/deb/ stable main" > /etc/apt/sources.list.d/google-chrome.list \
    && apt-get update \
    && apt-get install -y google-chrome-stable \
    && rm -rf /var/lib/apt/lists/*

# Create app directory
WORKDIR /app

# Copy package files first (for cache)
COPY package*.json ./
COPY tsconfig.json ./

# Install dependencies (includes puppeteer)
RUN npm ci --legacy-peer-deps --include=dev

# Install Chrome via Puppeteer to cache directory (for version matching fallback)
ENV PUPPETEER_CACHE_DIR=/opt/render/.cache/puppeteer
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=false
RUN mkdir -p /opt/render/.cache/puppeteer \
    && npx puppeteer browsers install chrome --path=/opt/render/.cache/puppeteer

# Puppeteer config — use system Chrome, fallback to cache dir
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable
ENV PUPPETEER_CACHE_DIR=/opt/render/.cache/puppeteer
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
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