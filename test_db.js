const mongoose = require('mongoose');
require('dotenv').config();

async function test() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    console.log('MONGODB_URI is not defined in .env');
    process.exit(1);
  }
  console.log(`Connecting to: ${uri.split('@')[1]}`); // Mask credentials
  try {
    await mongoose.connect(uri, { serverSelectionTimeoutMS: 15000 });
    console.log('✅ Connection SUCCESS!');
    process.exit(0);
  } catch (err) {
    console.error('❌ Connection FAILED!');
    console.error(err.message);
    process.exit(1);
  }
}

test();
