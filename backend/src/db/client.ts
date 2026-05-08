import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required.");
}

// Single shared connection pool. `max: 1` is fine for dev; raise in prod.
const queryClient = postgres(connectionString, { max: 10 });

export const db = drizzle(queryClient, { schema, logger: false });
export type DB = typeof db;
