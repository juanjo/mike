import "server-only";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  throw new Error("DATABASE_URL is required (frontend server context).");
}

const queryClient = postgres(connectionString, { max: 5 });
export const db = drizzle(queryClient, { schema });
export { schema };
