import "dotenv/config";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required.");
}

// Shared connection pool. Raise max in prod if needed.
const queryClient = postgres(connectionString, { max: 10 });

export const db = drizzle(queryClient, { schema, logger: false });
export type DB = typeof db;
