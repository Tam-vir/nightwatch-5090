import { MongoClient, type Db } from "mongodb";

let client: MongoClient | undefined;
let database: Db | undefined;
/** The URI the cached client was built with. */
let clientUri: string | undefined;

/**
 * How long the driver waits for a server before giving up.
 *
 * The write-behind must not hold up the service: a database that is not there
 * has to fail fast, not after the default 30 seconds.
 */
const SERVER_SELECTION_TIMEOUT_MS = 2000;

/**
 * The database, if there is one.
 *
 * Throws when MONGODB_URI is not set or the server cannot be reached. The
 * caller - the write-behind - catches it and carries on: the night lives in
 * memory, and the service is correct without a database.
 *
 * The client is cached, but the cache is keyed on the URI: a client built for
 * one URI must never be handed back for another. Without this, a change of
 * MONGODB_URI keeps using the old connection, and a write meant for an
 * unreachable database lands on the old one instead.
 */
export async function getDatabase(): Promise<Db> {
  const uri = process.env.MONGODB_URI;

  if (!uri) {
    throw new Error("MONGODB_URI is not configured");
  }

  if (!database || clientUri !== uri) {
    // The URI changed: drop the old client rather than reuse it.
    if (client) {
      await client.close().catch(() => undefined);
      client = undefined;
      database = undefined;
    }

    client = new MongoClient(uri, {
      serverSelectionTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
      connectTimeoutMS: SERVER_SELECTION_TIMEOUT_MS,
    });
    await client.connect();
    database = client.db(process.env.MONGODB_DB_NAME ?? "night-watch");
    clientUri = uri;
  }

  return database;
}

export async function closeDatabase(): Promise<void> {
  await client?.close();
  client = undefined;
  database = undefined;
  clientUri = undefined;
}
