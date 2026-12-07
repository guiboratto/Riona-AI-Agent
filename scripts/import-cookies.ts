#!/usr/bin/env npx ts-node
import { connectDB } from '../src/config/db';
import { saveCookiesToDB, loadCookiesFromDB, getCookieStatus } from '../src/utils/cookieDb';
import logger from '../src/config/logger';
import * as fs from 'fs/promises';
import * as path from 'path';

async function importCookies() {
  const args = process.argv.slice(2);
  const accountKey = args[0] || 'default';
  const cookiesPath = args[1] || './cookies/Instagramcookies.json';

  try {
    await connectDB();
    
    // Read cookies from file
    const cookiesData = await fs.readFile(cookiesPath, 'utf-8');
    const cookies = JSON.parse(cookiesData);
    
    if (!Array.isArray(cookies)) {
      throw new Error('Cookies file must contain an array of cookie objects');
    }
    
    console.log(`Importing ${cookies.length} cookies for account: ${accountKey}`);
    await saveCookiesToDB(accountKey, cookies);
    
    const status = await getCookieStatus(accountKey);
    console.log('Cookie status after import:', status);
    
    process.exit(0);
  } catch (error) {
    logger.error('Failed to import cookies:', error);
    process.exit(1);
  }
}

async function showCookieStatus() {
  const args = process.argv.slice(2);
  const accountKey = args[0] || 'default';
  
  try {
    await connectDB();
    const status = await getCookieStatus(accountKey);
    console.log('Cookie status:', JSON.stringify(status, null, 2));
    process.exit(0);
  } catch (error) {
    logger.error('Failed to get cookie status:', error);
    process.exit(1);
  }
}

async function exportCookies() {
  const args = process.argv.slice(2);
  const accountKey = args[0] || 'default';
  const outputPath = args[1] || './cookies/Instagramcookies.json';
  
  try {
    await connectDB();
    const cookies = await loadCookiesFromDB(accountKey);
    
    if (cookies.length === 0) {
      console.log('No cookies found in DB for account:', accountKey);
      process.exit(1);
    }
    
    const dir = path.dirname(outputPath);
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(outputPath, JSON.stringify(cookies, null, 2));
    
    console.log(`Exported ${cookies.length} cookies to ${outputPath}`);
    process.exit(0);
  } catch (error) {
    logger.error('Failed to export cookies:', error);
    process.exit(1);
  }
}

// CLI
const command = process.argv[2];

switch (command) {
  case 'import':
    importCookies();
    break;
  case 'status':
    showCookieStatus();
    break;
  case 'export':
    exportCookies();
    break;
  default:
    console.log(`
Usage:
  npx ts-node scripts/import-cookies.ts import [accountKey] [cookiesPath]
  npx ts-node scripts/import-cookies.ts status [accountKey]
  npx ts-node scripts/import-cookies.ts export [accountKey] [outputPath]

Examples:
  npx ts-node scripts/import-cookies.ts import default ./cookies/Instagramcookies.json
  npx ts-node scripts/import-cookies.ts status default
  npx ts-node scripts/import-cookies.ts export default ./cookies/backup.json
`);
    process.exit(1);
}