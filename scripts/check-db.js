import { database } from '../lib/database.js';
import handler from '../api/platform.js';

const url = process.env.DATABASE_URL || process.env.POSTGRES_URL;
if (!url) throw new Error('DraftRoom database is not configured.');
try {
  await database(url).query('SELECT 1');
  let status = 500;
  await handler({method:'GET', headers:{}, query:{route:'bootstrap'}}, {
    setHeader() {},
    status(code) { status = code; return this; },
    json() {}
  });
  if (status !== 200) throw new Error('Application initialization failed');
  console.log('DraftRoom database initialized.');
} catch (error) {
  console.error('DraftRoom database check failed:', error.code || error.name);
  process.exitCode = 1;
}
