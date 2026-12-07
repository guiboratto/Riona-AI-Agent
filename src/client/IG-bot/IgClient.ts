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
  setIgCooldown 
} from "../../utils";
import { getIgProfile } from "../../config/igProfile";
import { setLastRunSummary } from "../../utils/igRunSummary";
import { getCommentFilterConfig, shouldSkipComment } from "../../utils/commentFilters";
import { runAgent } from "../../Agent";
import { getInstagramCommentSchema } from "../../Agent/schema";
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

    async init(): Promise<void> {
        const width = 1280;
        const height = 800;
        const screenWidth = 1920;
        const screenHeight = 1080;
        const left = Math.floor((screenWidth - width) / 2);
        const top = Math.floor((screenHeight - height) / 2);
        
        this.browser = await puppeteerExtra.launch({
            headless: true,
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
            ],
        });
        this.page = await this.browser.newPage();
        const userAgent = new UserAgent({ deviceCategory: "desktop" });
        await this.page.setUserAgent(userAgent.toString());
        await this.page.setViewport({ width, height });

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
        if (!this.page) throw new Error("Page not initialized");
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
            logger.warn(`Daily action limit reached (${dailyState.count}/${dailyLimit}).`);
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
        const page = this.page;
        while (postIndex <= maxPosts) {
            if (typeof getShouldExitInteractions === 'function' && getShouldExitInteractions()) {
                console.log('Exit from interactions requested. Stopping loop.');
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
                    console.log(`Post ${postIndex} appears sponsored. Skipping interactions.${reason}`);
                    summary.skippedSponsored++;
                    await delay(1000);
                    await page.evaluate(() => {
                        window.scrollBy(0, window.innerHeight);
                    });
                    postIndex++;
                    continue;
                }

                const likeIconSelector = `${postSelector} svg[aria-label="Like"], ${postSelector} svg[aria-label="Unlike"]`;
                const likeIcon = await page.$(likeIconSelector);
                let ariaLabel: string | null = null;
                if (likeIcon) {
                    ariaLabel = await likeIcon.evaluate((el: Element) => {
                        const self = el.getAttribute("aria-label");
                        if (self) return self;
                        const button = el.closest("button");
                        return button ? button.getAttribute("aria-label") : null;
                    });
                }
                if (ariaLabel === "Like" && likeIcon) {
                    console.log(`Liking post ${postIndex}...`);
                    await likeIcon.click();
                    await page.keyboard.press("Enter");
                    console.log(`Post ${postIndex} liked.`);
                    if (dailyLimit > 0) {
                        await incrementIgDailyCount(1);
                    }
                    summary.likes++;
                } else if (ariaLabel === "Unlike") {
                    console.log(`Post ${postIndex} is already liked.`);
                } else {
                    console.log(`Like button not found for post ${postIndex}.`);
                }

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
                    const prompt = `human-like Instagram comment based on to the following post: "${caption}". make sure the reply
            Matchs the tone of the caption (casual, funny, serious, or sarcastic).
            Sound organic—avoid robotic phrasing, overly perfect grammar, or anything that feels AI-generated.
            Use relatable language, including light slang, emojis (if appropriate), and subtle imperfections like minor typos or abbreviations (e.g., 'lol' or 'omg').
            If the caption is humorous or sarcastic, play along without overexplaining the joke.
            If the post is serious (e.g., personal struggles, activism), respond with empathy and depth.
            Avoid generic praise ('Great post!'); instead, react specifically to the content (e.g., 'The way you called out pineapple pizza haters 😂👏').
            *Keep it concise (1-2 sentences max) and compliant with Instagram's guidelines (no spam, harassment, etc.).*`;
                    const schema = getInstagramCommentSchema();
                    const result = await runAgent(schema, prompt);
                    const comment = result?.comment || "Nice post! 👍";
                    const filterCfg = getCommentFilterConfig();
                    if (shouldSkipComment(comment, filterCfg)) {
                        console.log(`Comment blocked by filters for post ${postIndex}.`);
                    } else {
                        await commentBox.click();
                        await commentBox.type(comment);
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
                            await (postButtonElement as puppeteer.ElementHandle<Element>).click();
                            console.log(`Comment posted on post ${postIndex}.`);
                            if (dailyLimit > 0) {
                                await incrementIgDailyCount(1);
                            }
                            summary.comments++;
                            await delay(2000);
                        } else {
                            console.log("Post button not found.");
                        }
                    }
                } else {
                    console.log("Comment box not found.");
                }
                summary.postsVisited++;
                if (dailyLimit > 0) {
                    const updated = await getIgDailyState();
                    if (updated.count >= dailyLimit) {
                        logger.warn(`Daily action limit reached (${updated.count}/${dailyLimit}). Stopping.`);
                        break;
                    }
                }
                const waitTime =
                    Math.floor(Math.random() * (profile.maxDelayMs - profile.minDelayMs + 1)) +
                    profile.minDelayMs;
                console.log(`Waiting ${waitTime / 1000} seconds before moving to the next post...`);
                await delay(waitTime);
                await delay(1000);
                await page.evaluate(() => {
                    window.scrollBy(0, window.innerHeight);
                });
                postIndex++;
            } catch (error) {
                console.error(`Error interacting with post ${postIndex}:`, error);
                summary.errors++;
                break;
            }
        }
        const finishedAt = new Date();
        summary.finishedAt = finishedAt.toISOString();
        summary.durationMs = finishedAt.getTime() - startedAt.getTime();
        setLastRunSummary(summary);
        logger.info(`IG run summary: ${JSON.stringify(summary)}`);
    }

    async scrapeFollowers(targetAccount: string, maxFollowers: number) {
        if (!this.page) throw new Error("Page not initialized");
        const page = this.page;
        try {
            await page.goto(`https://www.instagram.com/${targetAccount}/followers/`, {
                waitUntil: "networkidle2",
            });
            console.log(`Navigated to ${targetAccount}'s followers page`);

            try {
                await page.waitForSelector('div a[role="link"] span[title]');
            } catch {
                await page.waitForSelector('div[role="dialog"]');
            }
            console.log("Followers modal loaded");

            const followers: string[] = [];
            let previousHeight = 0;
            let currentHeight = 0;
            maxFollowers = maxFollowers + 4;
            console.log(maxFollowers);
            while (followers.length < maxFollowers) {
                const newFollowers = await page.evaluate(() => {
                    const followerElements =
                        document.querySelectorAll('div a[role="link"]');
                    return Array.from(followerElements)
                        .map((element) => element.getAttribute("href"))
                        .filter(
                            (href): href is string => href !== null && href.startsWith("/")
                        )
                        .map((href) => href.substring(1));
                });

                for (const follower of newFollowers) {
                    if (!followers.includes(follower) && followers.length < maxFollowers) {
                        followers.push(follower);
                        console.log(`Found follower: ${follower}`);
                    }
                }

                await page.evaluate(() => {
                    const dialog = document.querySelector('div[role="dialog"]');
                    if (dialog) {
                        dialog.scrollTop = dialog.scrollHeight;
                    }
                });

                await delay(1000);

                currentHeight = await page.evaluate(() => {
                    const dialog = document.querySelector('div[role="dialog"]');
                    return dialog ? dialog.scrollHeight : 0;
                });

                if (currentHeight === previousHeight) {
                    console.log("Reached the end of followers list");
                    break;
                }

                previousHeight = currentHeight;
            }

            console.log(`Successfully scraped ${followers.length - 4} followers`);
            return followers.slice(4, maxFollowers);
        } catch (error) {
            console.error(`Error scraping followers for ${targetAccount}:`, error);
            throw error;
        }
    }

    public async close() {
        if (this.browser) {
            await this.browser.close();
            this.browser = null;
            this.page = null;
        }
    }
}

export async function scrapeFollowersHandler(targetAccount: string, maxFollowers: number) {
    const client = new IgClient();
    await client.init();
    const followers = await client.scrapeFollowers(targetAccount, maxFollowers);
    await client.close();
    return followers;
}