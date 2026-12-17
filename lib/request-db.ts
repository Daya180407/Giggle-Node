import "server-only";
import { cache } from "react";
import { refreshDb } from "./store";
import type { DB } from "./types";

/**
 * One fresh DB read per server request. Layout, generateMetadata and the page
 * share the same result, so the Supabase version check runs once instead of
 * once per component tree segment.
 */
export const requestDb = cache((): Promise<DB> => refreshDb(0));
