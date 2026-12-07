import mongoose from 'mongoose';
import { connectDB } from '../config/db';
import logger from '../config/logger';

const cookieSchema = new mongoose.Schema({
  accountKey: { type: String, required: true, unique: true },
  cookies: { type: [mongoose.Schema.Types.Mixed], required: true },
  updatedAt: { type: Date, default: Date.now },
});

const CookieModel = mongoose.models.InstagramCookie || mongoose.model('InstagramCookie', cookieSchema);

export async function saveCookiesToDB(accountKey: string, cookies: any[]): Promise<void> {
  await connectDB();
  await CookieModel.findOneAndUpdate(
    { accountKey },
    { accountKey, cookies, updatedAt: new Date() },
    { upsert: true, new: true }
  );
  logger.info(`Cookies saved to DB for account: ${accountKey}`);
}

export async function loadCookiesFromDB(accountKey: string): Promise<any[]> {
  await connectDB();
  const doc = await CookieModel.findOne({ accountKey });
  return doc?.cookies || [];
}

export async function cookiesExistInDB(accountKey: string): Promise<boolean> {
  const cookies = await loadCookiesFromDB(accountKey);
  if (cookies.length === 0) return false;
  const now = Math.floor(Date.now() / 1000);
  return cookies.some((c: any) => (c.name === 'sessionid' || c.name === 'csrftoken') && c.expires > now);
}

export async function deleteCookiesFromDB(accountKey: string): Promise<void> {
  await connectDB();
  await CookieModel.deleteOne({ accountKey });
  logger.info(`Cookies deleted from DB for account: ${accountKey}`);
}

export async function getCookieStatus(accountKey: string): Promise<{ exists: boolean; count: number; expiresAt?: number }> {
  const cookies = await loadCookiesFromDB(accountKey);
  if (cookies.length === 0) return { exists: false, count: 0 };
  const sessionCookie = cookies.find((c: any) => c.name === 'sessionid');
  return {
    exists: true,
    count: cookies.length,
    expiresAt: sessionCookie?.expires ? sessionCookie.expires * 1000 : undefined,
  };
}