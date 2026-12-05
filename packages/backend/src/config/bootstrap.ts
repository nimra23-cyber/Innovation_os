/**
 * Must be the FIRST import of the process entry point.
 * Several modules (feature flags, AI clients) read process.env when they are
 * first imported, so `.env` has to be loaded before any of them is evaluated.
 */
import { loadDotEnv } from './env';

loadDotEnv();
