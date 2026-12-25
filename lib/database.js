import pg from 'pg';

let pool;
function sslConnectionString(connectionString) {
  try {
    const url = new URL(connectionString);
    if (!url.searchParams.has('uselibpqcompat')) url.searchParams.set('uselibpqcompat', 'true');
    return url.toString();
  } catch {
    return connectionString;
  }
}
export function database(connectionString) {
  if (!pool) pool = new pg.Pool({
    connectionString: sslConnectionString(connectionString), max: 1, allowExitOnIdle: true,
    idleTimeoutMillis: 10000, connectionTimeoutMillis: 10000
  });
  // Queries are executed when awaited, or in order inside a transaction.
  function query(text, values = []) {
    return {
      text, values,
      then(resolve, reject) {
        return pool.query(text, values).then(result => result.rows).then(resolve, reject);
      }
    };
  }
  async function transaction(queries) {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const results = [];
      for (const item of queries) results.push((await client.query(item.text, item.values)).rows);
      await client.query('COMMIT');
      return results;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }
  return {query, transaction};
}
