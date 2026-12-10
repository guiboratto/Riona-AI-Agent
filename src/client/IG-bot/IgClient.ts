import * as puppeteer from 'puppeteer';
import puppeteerExtra from "puppeteer-extra";
import StealthPlugin from "puppeteer-extra-plugin-stealth";
import AdblockerPlugin from "puppeteer-extra-plugin-adblocker";
import UserAgent from "user-agents";
import { Server } from "proxy-chain";
import { IGpassword, IGusername } from "../../secret";
import logger from "../../config/logger";
import {
  cookiesExistInDB,
  loadCookiesFromDB,
  saveCookiesToDB,
  getIgDailyState,
  incrementIgDailyCount,
  getIgCooldown,
  setIgCooldown,
  getIgHourlyState,
  incrementIgHourlyCount
} from "../../utils";
import { getIgProfile } from "../../config/igProfile";
import { setLastRunSummary } from "../../utils/igRunSummary";
import { getCommentFilterConfig, shouldSkipComment } from "../../utils/commentFilters";
import { runAgent } from "../../Agent";
import { getInstagramCommentSchema } from "../../Agent/schema";
import { buildVoiceSystemPrompt, adrianStyleConfig, VOICE_LEXICON } from "../../config/adrian-style";
import readline from "readline";
import fs from "fs/promises";
import { getShouldExitInteractions } from '../../api/agent';

// Add stealth plugin to puppeteer
puppeteerExtra.use(StealthPlugin());
puppeteerExtra.use(
  AdblockerPlugin({
    interceptResolutionPriority: puppeteer.DEFAULT_INTERCEPT_RESOLUTION_PRIORITY,
  })
);

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

// ============================================
// ANTI-BAN / HUMAN-LIKE BEHAVIOR UTILITIES
// ============================================

/** Check if we're in a scheduled break (night, lunch, Sunday) */
function isInScheduledBreak(): boolean {
  const now = new Date();
  const kyivTime = new Date(now.toLocaleString('en-US', { timeZone: 'Europe/Kyiv' }));
  const hour = kyivTime.getHours();
  const day = kyivTime.getDay(); // 0 = Sunday
  const minute = kyivTime.getMinutes();

  // Night mode: 22:00 - 08:00
  if (hour >= 22 || hour < 8) return true;
  // Lunch break: 13:00 - 14:00
  if (hour === 13) return true;
  // Weekly rest: Sunday
  if (day === 0) return true;

  return false;
}

/** Check hourly limit */
async function checkHourlyLimit(): Promise<boolean> {
  const hourlyState = await getIgHourlyState();
  const limit = adrianStyleConfig.limits.commentsPerHour || 5;
  return hourlyState.count < limit;
}

/** Random viewport size for fingerprint variation */
function getRandomViewport(): { width: number; height: number } {
  const viewports = [
    { width: 1280, height: 720 },
    { width: 1366, height: 768 },
    { width: 1440, height: 900 },
    { width: 1536, height: 864 },
    { width: 1600, height: 900 },
    { width: 1920, height: 1080 },
  ];
  return viewports[Math.floor(Math.random() * viewports.length)];
}

/** Random scroll behavior */
async function humanLikeScroll(page: puppeteer.Page): Promise<void> {
  const scrollAmount = Math.floor(Math.random() * 300) + 400; // 400-700px
  const steps = Math.floor(Math.random() * 3) + 2; // 2-4 steps
  const stepSize = scrollAmount / steps;

  for (let i = 0; i < steps; i++) {
    await page.evaluate((step) => {
      window.scrollBy(0, step);
    }, stepSize);
    await delay(Math.floor(Math.random() * 300) + 100); // 100-400ms between steps
  }
}

/** Random mouse movement */
async function humanLikeMouseMove(page: puppeteer.Page): Promise<void> {
  const x = Math.floor(Math.random() * 1200) + 50;
  const y = Math.floor(Math.random() * 800) + 50;
  const steps = Math.floor(Math.random() * 5) + 5;
  await page.mouse.move(x, y, { steps });
}

/** Validate comment against voice rules before posting */
function validateCommentVoice(comment: string): { valid: boolean; reason?: string } {
  if (!comment || comment.trim().length === 0) {
    return { valid: false, reason: 'Empty comment' };
  }

  const words = comment.trim().split(/\s+/).length;
  if (words < 10 || words > 80) { // Slightly wider than config for safety margin
    return { valid: false, reason: `Word count ${words} outside 10-80 range` };
  }

  // Check for forbidden words from config
  const forbidden = adrianStyleConfig.comments.avoid.concat(VOICE_LEXICON.forbidden || []);
  const lower = comment.toLowerCase();
  for (const word of forbidden) {
    if (lower.includes(word.toLowerCase())) {
      return { valid: false, reason: `Forbidden word: ${word}` };
    }
  }

  // Check for hook (must start with one)
  const hooks = VOICE_LEXICON.hooks || ['Йой.', 'Но.', 'Ади.', 'Гм.', 'Стоп-стоп.', 'Фух.', 'Е.'];
  const hasHook = hooks.some((h: string) => comment.trim().startsWith(h));
  if (!hasHook) {
    return { valid: false, reason: 'Missing required hook at start' };
  }

  // Check for closer (must end with one)
  const closers = VOICE_LEXICON.closers || ['Но та.', 'От так.', 'Файно.', 'Йду далі.', 'Так.', 'Буває.'];
  const hasCloser = closers.some((c: string) => comment.trim().endsWith(c));
  if (!hasCloser) {
    return { valid: false, reason: 'Missing required closer at end' };
  }

  // Check dialect markers count (max 3)
  const dialectMarkers = VOICE_LEXICON.hutsul?.markers || [];
  let markerCount = 0;
  for (const marker of dialectMarkers) {
    const regex = new RegExp(`\\b${marker}\\b`, 'i');
    if (regex.test(comment)) markerCount++;
  }
  if (markerCount > 3) {
    return { valid: false, reason: `Too many dialect markers: ${markerCount}` };
  }

  return { valid: true };
}

export class IgClient {
    private browser: puppeteer.Browser | null = null;
    private page: puppeteer.Page | null = null;
    private username: string;
    private password: string;
    private accountKey: string;

    constructor(username?: string, password?: string, accountKey: string = 'default') {
        this.username = username || '';
        this.password = password || '';
        this.accountKey = accountKey || 'default';
    }

    private findPuppeteerChrome(cacheDir: string): string {
        const fs = require('fs');
        const path = require('path');
        const chromeDir = path.join(cacheDir, 'chrome');
        if (!fs.existsSync(chromeDir)) {
            throw new Error(`Puppeteer Chrome cache directory not found: ${chromeDir}`);
        }
        
        // DEBUG: Log what's in the cache directory
        const contents = fs.readdirSync(chromeDir);
        logger.info(`Puppeteer cache directory contents: ${chromeDir}`, { contents });
        
        const versions = contents.sort().reverse(); // newest first
        for (const version of versions) {
            const versionPath = path.join(chromeDir, version);
            const versionContents = fs.existsSync(versionPath) ? fs.readdirSync(versionPath) : [];
            logger.info(`Checking version dir: ${version}`, { contents: versionContents });
            
            // Check both chrome-linux (32-bit) and chrome-linux64 (64-bit) directories
            for (const subDir of ['chrome-linux64', 'chrome-linux']) {
                const chromePath = path.join(versionPath, subDir, 'chrome');
                if (fs.existsSync(chromePath)) {
                    logger.info(`Found Puppeteer Chrome at: ${chromePath}`);
                    return chromePath;
                }
            }
        }
        throw new Error(`No Puppeteer Chrome executable found in cache: ${chromeDir}`);
    }

    async init(): Promise<void> {
        // Random viewport for fingerprint variation
        const viewport = getRandomViewport();
        const width = viewport.width;
        const height = viewport.height;
        const screenWidth = 1920;
        const screenHeight = 1080;
        const left = Math.floor((screenWidth - width) / 2);
        const top = Math.floor((screenHeight - height) / 2);

        // Random User-Agent for each session
        const userAgent = new UserAgent({ deviceCategory: "desktop" });

        // Explicitly find Puppeteer Chrome in cache dir (avoid system Chrome fallback)
        const cacheDir = process.env.PUPPETEER_CACHE_DIR || '/opt/render/.cache/puppeteer';
        const executablePath = this.findPuppeteerChrome(cacheDir);

        this.browser = await puppeteerExtra.launch({
            headless: true,
            timeout: 60000,
            executablePath,
            userDataDir: '/home/appuser/.config/google-chrome',
            args: [
                `--window-size=${width},${height}`,
                `--window-position=${left},${top}`,
                '--no-sandbox',
                '--disable-setuid-sandbox',
                '--disable-dev-shm-usage',
                '--disable-accelerated-2d-canvas',
                '--no-first-run',
                '--no-zygote',
                '--disable-gpu',
                '--disable-crash-reporter',
                '--disable-breakpad',
                '--disable-crashpad',
                '--disable-extensions',
                '--disable-background-networking',
                '--disable-background-timer-throttling',
                '--disable-backgrounding-occluded-windows',
                '--disable-renderer-backgrounding',
                '--disable-features=TranslateUI,BlinkGenPropertyTrees,Crashpad,Breakpad',
                '--disable-ipc-flooding-protection',
                '--no-crash-upload',
                '--crashpad-handler=/dev/null',
            ],
            env: {
                ...process.env,
                CHROME_CRASHPAD_PIPE_NAME: '',
                CHROME_CRASHPAD_DATABASE: '',
            },
        });
        this.page = await this.browser.newPage();
        await this.page.setUserAgent(userAgent.toString());
        await this.page.setViewport({ width, height });

        // Enable CDP for more control if needed
        const client = await this.page.target().createCDPSession();
        await client.send('Network.enable');

        // Try cookie-based login first (bypasses 2FA)
        if (await cookiesExistInDB(this.accountKey)) {
            const success = await this.loginWithCookiesFromDB();
            if (!success) {
                logger.warn("Cookie login failed, falling back to credentials (will fail if 2FA enabled)");
                await this.loginWithCredentials();
            }
        } else {
            logger.info("No valid cookies in DB. Attempting credential login (will fail if 2FA enabled)...");
            await this.loginWithCredentials();
        }
    }

    private async loginWithCookiesFromDB(): Promise<boolean> {
        if (!this.page) throw new Error("Page not initialized");
        const cookies = await loadCookiesFromDB(this.accountKey);
        if (cookies.length === 0) {
            logger.warn("No cookies found in DB for account: " + this.accountKey);
            return false;
        }

        try {
            await this.page.setCookie(...cookies);
            logger.info(`Loaded ${cookies.length} cookies from DB. Navigating to Instagram...`);
            
            await this.page.goto("https://www.instagram.com/", {
                waitUntil: "networkidle2",
                timeout: 30000,
            });
            
            const url = this.page.url();
            if (url.includes("/login/") || url.includes("/challenge/") || url.includes("/accounts/onetap")) {
                logger.warn("Cookies are invalid/expired or 2FA challenge required. Cookie login failed.");
                return false;
            }
            
            logger.info("Successfully logged in with cookies from DB (2FA bypassed).");
            await this.handleNotificationPopup();
            return true;
        } catch (error) {
            logger.warn("Cookie login failed:", error);
            return false;
        }
    }

    private async loginWithCredentials(retry = false): Promise<void> {
        if (!this.username || !this.password) {
            throw new Error("Instagram credentials are required for login. Set IGusername and IGpassword in .env");
        }
        if (!this.page || !this.browser) throw new Error("Browser/Page not initialized");
        
        try {
            logger.info("Logging in with credentials...");
            await this.page.goto("https://www.instagram.com/accounts/login/", {
                waitUntil: "networkidle2",
                timeout: 30000,
            });
            
            // Check if 2FA is required immediately
            const currentUrl = this.page.url();
            if (currentUrl.includes("/challenge/") || currentUrl.includes("/two_factor/")) {
                throw new Error("2FA challenge detected during credential login. Cannot automate 2FA. Use cookie-based login instead: manually log in, export cookies, import via API.");
            }
            
            await this.page.waitForSelector('input[name="username"]', { timeout: 15000 });
            await this.page.type('input[name="username"]', this.username, { delay: 50 });
            await this.page.type('input[name="password"]', this.password, { delay: 50 });
            await this.page.click('button[type="submit"]');
            
            // Wait for navigation or challenge
            await this.page.waitForNavigation({ waitUntil: "networkidle2", timeout: 30000 });
            
            const afterLoginUrl = this.page.url();
            if (afterLoginUrl.includes("/challenge/") || afterLoginUrl.includes("/two_factor/") || afterLoginUrl.includes("/accounts/onetap")) {
                throw new Error("2FA challenge after login. Automation cannot handle 2FA. Solution: 1) Disable 2FA on Instagram account, OR 2) Manually log in once, export cookies, import via /api/import-cookies endpoint.");
            }
            
            const cookies = await this.page.cookies();
            await saveCookiesToDB(this.accountKey, cookies);
            logger.info("Successfully logged in with credentials and saved cookies to DB.");
            await this.handleNotificationPopup();
        } catch (error) {
            if (!retry && error instanceof Error && !error.message.includes("2FA")) {
                logger.warn("Login failed, retrying once...", error);
                await delay(5000);
                return this.loginWithCredentials(true);
            }
            throw error;
        }
    }

    async handleNotificationPopup() {
        if (!this.page) throw new Error("Page not initialized");
        try {
            const dialogSelector = 'div[role="dialog"]';
            await this.page.waitForSelector(dialogSelector, { timeout: 5000 });
            const dialog = await this.page.$(dialogSelector);

            if (dialog) {
                const notNowButtonSelectors = ["button", `div[role="button"]`];
                let notNowButton: puppeteer.ElementHandle<Element> | null = null;

                for (const selector of notNowButtonSelectors) {
                    const elements = await dialog.$$(selector);
                    for (const element of elements) {
                        try {
                            const text = await element.evaluate((el) => el.textContent);
                            if (text && text.trim().toLowerCase() === "not now") {
                                notNowButton = element;
                                break;
                            }
                        } catch (e) {
                            // Ignore stale elements
                        }
                    }
                    if (notNowButton) break;
                }

                if (notNowButton) {
                    try {
                        await notNowButton.evaluate((btn: any) => btn.click());
                        await delay(1500);
                    } catch (e) {
                        // Ignore
                    }
                }
            }
        } catch (error) {
            // No popup, continue
        }
    }

    private async isOnLoginOrChallenge(): Promise<boolean> {
        if (!this.page) return true;
        const url = this.page.url();
        return (
            url.includes("/accounts/login") ||
            url.includes("/challenge") ||
            url.includes("/accounts/onetap") ||
            url.includes("/accounts/suspended") ||
            url.includes("/accounts/blocked") ||
            url.includes("/two_factor")
        );
    }

    async ensureHomeFeedReady(timeoutMs = 20000): Promise<boolean> {
        if (!this.page) throw new Error("Page not initialized");
        if (await this.isOnLoginOrChallenge()) {
            logger.warn("Instagram requires login/challenge resolution. Feed is not ready.");
            return false;
        }

        const url = this.page.url();
        if (!url.startsWith("https://www.instagram.com/")) {
            await this.page.goto("https://www.instagram.com/", { waitUntil: "domcontentloaded" });
        }

        try {
            await this.page.waitForSelector("article", { timeout: timeoutMs });
            return true;
        } catch {
            logger.warn("Instagram home feed did not load in time.");
            return false;
        }
    }

    private async getPostUsernameByIndex(index: number): Promise<string | null> {
        if (!this.page) return null;
        const page = this.page;
        return await page.evaluate((i) => {
            const articleSel = `article:nth-of-type(${i})`;
            const articleEl = document.querySelector(articleSel);
            if (!articleEl) return null;

            const links = Array.from(articleEl.querySelectorAll('a[href]'));
            const hrefs = links
                .map((a) => a.getAttribute('href') || '')
                .filter(Boolean);

            for (const href of hrefs) {
                if (href.startsWith('/') && href.split('/').filter(Boolean).length === 1) {
                    return href.replace(/\//g, '');
                }
            }

            const headerLink = articleEl.querySelector('header a[href^="/"]');
            if (headerLink) {
                const href = headerLink.getAttribute('href') || '';
                if (href.startsWith('/') && href.split('/').filter(Boolean).length === 1) {
                    return href.replace(/\//g, '');
                }
            }

            return null;
        }, index);
    }

    async sendDirectMessage(username: string, message: string) {
        if (!this.page) throw new Error("Page not initialized");
        try {
            await this.sendDirectMessageWithMedia(username, message);
        } catch (error) {
            logger.error("Failed to send direct message", error);
            throw error;
        }
    }

    async sendDirectMessageWithMedia(username: string, message: string, mediaPath?: string) {
        if (!this.page) throw new Error("Page not initialized");
        try {
            await this.page.goto(`https://www.instagram.com/${username}/`, {
                waitUntil: "networkidle2",
            });
            await delay(3000);

            const messageButtonSelectors = ['div[role="button"]', "button", 'a[href*="/direct/t/"]', 'div[role="button"] span', 'div[role="button"] div'];
            let messageButton: puppeteer.ElementHandle<Element> | null = null;
            for (const selector of messageButtonSelectors) {
                const elements = await this.page.$$(selector);
                for (const element of elements) {
                    const text = await element.evaluate((el: Element) => el.textContent);
                    if (text && text.trim() === "Message") {
                        messageButton = element;
                        break;
                    }
                }
                if (messageButton) break;
            }
            if (!messageButton) throw new Error("Message button not found.");
            await messageButton.click();
            await delay(2000);
            await this.handleNotificationPopup();

            if (mediaPath) {
                const fileInput = await this.page.$('input[type="file"]');
                if (fileInput) {
                    await fileInput.uploadFile(mediaPath);
                    await this.handleNotificationPopup();
                    await delay(2000);
                } else {
                    logger.warn("File input for media not found.");
                }
            }

            const messageInputSelectors = ['textarea[placeholder="Message..."]', 'div[role="textbox"]', 'div[contenteditable="true"]', 'textarea[aria-label="Message"]'];
            let messageInput: puppeteer.ElementHandle<Element> | null = null;
            for (const selector of messageInputSelectors) {
                messageInput = await this.page.$(selector);
                if (messageInput) break;
            }
            if (!messageInput) throw new Error("Message input not found.");
            await messageInput.type(message);
            await this.handleNotificationPopup();
            await delay(2000);

            const sendButtonSelectors = ['div[role="button"]', "button"];
            let sendButton: puppeteer.ElementHandle<Element> | null = null;
            for (const selector of sendButtonSelectors) {
                const elements = await this.page.$$(selector);
                for (const element of elements) {
                    const text = await element.evaluate((el: Element) => el.textContent);
                    if (text && text.trim() === "Send") {
                        sendButton = element;
                        break;
                    }
                }
                if (sendButton) break;
            }
            if (!sendButton) throw new Error("Send button not found.");
            await sendButton.click();
            await this.handleNotificationPopup();
            console.log("Message sent successfully");
        } catch (error) {
            logger.error(`Failed to send DM to ${username}`, error);
            throw error;
        }
    }

    async sendDirectMessagesFromFile(file: Buffer | string, message: string, mediaPath?: string) {
        if (!this.page) throw new Error("Page not initialized");
        logger.info(`Sending DMs from provided file content`);
        let fileContent: string;
        if (Buffer.isBuffer(file)) {
            fileContent = file.toString('utf-8');
        } else {
            fileContent = file;
        }
        const usernames = fileContent.split("\n");
        for (const username of usernames) {
            if (username.trim()) {
                await this.handleNotificationPopup();
                await this.sendDirectMessageWithMedia(username.trim(), message, mediaPath);
                await this.handleNotificationPopup();
                await delay(30000);
            }
        }
    }

    private async isSponsoredInArticle(index: number): Promise<{ sponsored: boolean; reason?: string }> {
        if (!this.page) return { sponsored: false };
        const page = this.page;

        const defaultMarkers = ['sponsored', 'paid partnership'];
        const defaultButtonMarkers = ['learn more', 'shop now', 'sign up', 'install now', 'get offer', 'subscribe', 'book now'];
        const markers = this.getAdMarkers(defaultMarkers);
        const buttonMarkers = this.getAdButtonMarkers(defaultButtonMarkers);

        return await page.evaluate((i, markersList, buttonMarkersList) => {
            const articleSel = `article:nth-of-type(${i})`;
            const articleEl = document.querySelector(articleSel);
            if (!articleEl) return { sponsored: false };

            const allSpans = articleEl.querySelectorAll('span');
            for (const span of allSpans) {
                const text = (span.textContent || '').toLowerCase().trim();
                const matched = markersList.find((m) => text === m || text.startsWith(m));
                if (matched) {
                    return { sponsored: true, reason: `marker:${matched}` };
                }
            }

            const allButtonsText = Array.from(articleEl.querySelectorAll('div[role="button"], a[role="button"]'))
                .map(el => (el.textContent || '').toLowerCase());

            for (const text of allButtonsText) {
                const matched = buttonMarkersList.find((marker) => text.includes(marker));
                if (matched) {
                    return { sponsored: true, reason: `button:${matched}` };
                }
            }

            return { sponsored: false };
        }, index, markers, buttonMarkers);
    }

    private getAdMarkers(fallback: string[]): string[] {
        const raw = process.env.IG_AD_MARKERS;
        if (!raw) return fallback;
        const parsed = raw
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
        return parsed.length ? parsed : fallback;
    }

    private getAdButtonMarkers(fallback: string[]): string[] {
        const raw = process.env.IG_AD_BUTTON_MARKERS;
        if (!raw) return fallback;
        const parsed = raw
            .split(',')
            .map((s) => s.trim().toLowerCase())
            .filter(Boolean);
        return parsed.length ? parsed : fallback;
    }

    async interactWithPosts() {
        // Self-heal: initialize browser if not already done (e.g., after crash, close, or map reuse)
        if (!this.page) {
            logger.warn("Page not initialized, calling init()...");
            await this.init();
        }
        // TypeScript narrowing: after init(), this.page is guaranteed non-null
        const page = this.page!;

        // Check scheduled breaks (night, lunch, Sunday)
        if (isInScheduledBreak()) {
            logger.info("Scheduled break active (night/lunch/Sunday). Skipping interactions.");
            return;
        }

        // Check hourly limit
        if (!(await checkHourlyLimit())) {
            logger.warn("Hourly comment limit reached. Skipping interactions.");
            return;
        }

        const cooldown = await getIgCooldown();
        if (cooldown.until > Date.now()) {
            const minsLeft = Math.ceil((cooldown.until - Date.now()) / 60000);
            logger.warn(`IG cooldown active for ~${minsLeft} more minutes. Skipping interactions.`);
            return;
        }
        const ready = await this.ensureHomeFeedReady();
        if (!ready) {
            logger.warn("Skipping interactions because home feed is not ready.");
            return;
        }
        const profile = getIgProfile();
        const dailyLimit = profile.dailyMaxActions;
        const dailyState = await getIgDailyState();
        if (dailyLimit > 0 && dailyState.count >= dailyLimit) {
            logger.warn(`Daily comment limit reached (${dailyState.count}/${dailyLimit}).`);
            return;
        }
        const startedAt = new Date();
        const summary = {
            startedAt: startedAt.toISOString(),
            finishedAt: '',
            durationMs: 0,
            postsVisited: 0,
            likes: 0,
            comments: 0,
            skippedSponsored: 0,
            errors: 0,
        };
        let postIndex = 1;
        const maxPosts = profile.maxPostsPerRun;
        while (postIndex <= maxPosts) {
            if (typeof getShouldExitInteractions === 'function' && getShouldExitInteractions()) {
                console.log('Exit from interactions requested. Stopping loop.');
                break;
            }
            
            // Re-check hourly limit periodically
            if (postIndex % 3 === 0 && !(await checkHourlyLimit())) {
                logger.warn("Hourly limit reached during run. Stopping.");
                break;
            }

            try {
                const postSelector = `article:nth-of-type(${postIndex})`;
                if (!(await page.$(postSelector))) {
                    console.log("No more posts found. Ending iteration...");
                    break;
                }

                const sponsoredCheck = await this.isSponsoredInArticle(postIndex);
                if (sponsoredCheck.sponsored) {
                    const reason = sponsoredCheck.reason ? ` (${sponsoredCheck.reason})` : "";
                    console.log(`Post ${postIndex} appears sponsored. Skipping.${reason}`);
                    summary.skippedSponsored++;
                    await delay(1000);
                    await humanLikeScroll(page);
                    postIndex++;
                    continue;
                }

                // Skip likes entirely - only comments
                const username = await this.getPostUsernameByIndex(postIndex);
                if (username) {
                    console.log(`Post ${postIndex} by @${username}`);
                } else {
                    console.log(`Post ${postIndex} username not found.`);
                }

                const captionSelector = `${postSelector} div.x9f619 span._ap3a div span._ap3a`;
                const captionElement = await page.$(captionSelector);
                let caption = "";
                if (captionElement) {
                    caption = await captionElement.evaluate((el) => (el as HTMLElement).innerText);
                    console.log(`Caption for post ${postIndex}: ${caption}`);
                } else {
                    console.log(`No caption found for post ${postIndex}.`);
                }

                const moreLinkSelector = `${postSelector} div.x9f619 span._ap3a span div span.x1lliihq`;
                const moreLink = await page.$(moreLinkSelector);
                if (moreLink && captionElement) {
                    console.log(`Expanding caption for post ${postIndex}...`);
                    await moreLink.click();
                    const expandedCaption = await captionElement.evaluate((el) => (el as HTMLElement).innerText);
                    console.log(`Expanded Caption for post ${postIndex}: ${expandedCaption}`);
                    caption = expandedCaption;
                }

                const commentBoxSelector = `${postSelector} textarea[aria-label*="comment"], ${postSelector} textarea[placeholder*="comment"], ${postSelector} textarea`;
                const commentBox = await page.$(commentBoxSelector);
                if (commentBox) {
                    console.log(`Commenting on post ${postIndex}...`);
                    const prompt = `${buildVoiceSystemPrompt()}

POST: "${caption}"

Generate ONE comment following the voice rules above. Output only the comment text.`;
                    const schema = getInstagramCommentSchema();
                    const result = await runAgent(schema, prompt);
                    const comment = result?.comment || "Йой. Зайшло, чесно. Но та.";
                    
                    // Validate comment against voice rules
                    const voiceValidation = validateCommentVoice(comment);
                    if (!voiceValidation.valid) {
                        console.log(`Comment rejected by voice validation: ${voiceValidation.reason}`);
                    } else {
                        const filterCfg = getCommentFilterConfig();
                        if (shouldSkipComment(comment, filterCfg)) {
                            console.log(`Comment blocked by filters for post ${postIndex}.`);
                        } else {
                            // Human-like mouse movement before interacting
                            await humanLikeMouseMove(page);
                            await commentBox.click();
                            await commentBox.type(comment, { delay: Math.floor(Math.random() * 100) + 50 }); // Human-like typing
                            
                            const postButton = await page.evaluateHandle((sel) => {
                                const article = document.querySelector(sel);
                                if (!article) return null;
                                const buttons = Array.from(
                                    article.querySelectorAll('div[role="button"], button')
                                );
                                return buttons.find(
                                    (button) =>
                                        (button.textContent || "").trim() === "Post" &&
                                        !button.hasAttribute("disabled")
                                ) || null;
                            }, postSelector);
                            const postButtonElement = postButton && postButton.asElement ? postButton.asElement() : null;
                            if (postButtonElement) {
                                console.log(`Posting comment on post ${postIndex}...`);
                                await humanLikeMouseMove(page);
                                await (postButtonElement as puppeteer.ElementHandle<Element>).click();
                                console.log(`Comment posted on post ${postIndex}.`);
                                if (dailyLimit > 0) {
                                    await incrementIgDailyCount(1);
                                }
                                await incrementIgHourlyCount(1);
                                summary.comments++;
                                await delay(2000);
                            } else {
                                console.log("Post button not found.");
                            }
                        }
                    }
                } else {
                    console.log("Comment box not found.");
                }
                summary.postsVisited++;
                if (dailyLimit > 0) {
                    const updated = await getIgDailyState();
                    if (updated.count >= dailyLimit) {
                        logger.warn(`Daily comment limit reached (${updated.count}/${dailyLimit}). Stopping.`);
                        break;
                    }
                }
                const waitTime =
                    Math.floor(Math.random() * (profile.maxDelayMs - profile.minDelayMs + 1)) +
                    profile.minDelayMs;
                console.log(`Waiting ${waitTime / 1000} seconds before moving to the next post...`);
                await delay(waitTime);
                // Human-like scroll instead of fixed scroll
                await humanLikeScroll(page);
                // Occasional random mouse movement
                if (Math.random() < 0.3) {
                    await humanLikeMouseMove(page);
                }
                postIndex++;
            } catch (error) {
                console.error(`Error interacting with post ${postIndex}:`, error);
                summary.errors++;
                // Continue to next post instead of breaking
                await humanLikeScroll(page);
                postIndex++;
            }
        }
        const finishedAt = new Date();
        summary.finishedAt = finishedAt.toISOString();
        summary.durationMs = finishedAt.getTime() - startedAt.getTime();
        setLastRunSummary(summary);
        logger.info(`IG run summary: ${JSON.stringify(summary)}`);
    }

    async scrapeFollowers(targetAccount: string, maxFollowers: number) {
        // DISABLED: Follower scraping is a major ban risk on Instagram.
        // This functionality has been intentionally disabled for account safety.
        logger.error("scrapeFollowers() is DISABLED - follower scraping triggers Instagram bans. Use comment-only mode only.");
        throw new Error("Follower scraping disabled for anti-ban safety. This method intentionally removed.");
    }

    public async close() {
        if (this.browser) {
            await this.browser.close();
            this.browser = null;
            this.page = null;
        }
    }
}

// DISABLED: Follower scraping handler - major ban risk
// export async function scrapeFollowersHandler(targetAccount: string, maxFollowers: number) {
//     const client = new IgClient();
//     await client.init();
//     const followers = await client.scrapeFollowers(targetAccount, maxFollowers);
//     await client.close();
//     return followers;
// }