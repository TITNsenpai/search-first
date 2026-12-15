#!/usr/bin/env node
/**
 * Standalone MCP stdio server entrypoint bundled inside `<agent>/skills/search-first/engine/mcp_entry.mjs`.
 */
import path from "path";
import os from "os";
import { fileURLToPath } from "url";
import { startMcpStdioServer } from "./mcp_server.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const homeDir = process.env.SEARCH_FIRST_HOME || os.homedir();
const dataDir = path.resolve(__dirname, "..", "hook");

startMcpStdioServer({ homeDir, dataDir });
