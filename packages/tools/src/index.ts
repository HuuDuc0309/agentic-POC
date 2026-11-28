/**
 * `@ai-agent/tools` — the built-in toolset.
 *
 * Kept out of `core` on purpose: `core` defines what a tool *is* (the `Tool`
 * interface, the registry, the zod bridge). This package is one implementation of
 * that contract, with the same standing as the MCP tools that arrive in Phase 7.
 * If the built-ins lived in `core`, every future backend would have to be added
 * there too and `core` would slowly become "the filesystem package".
 */

export * from "./path.js";
export * from "./tools/edit-file.js";
export * from "./tools/list-files.js";
export * from "./tools/read-file.js";
export * from "./tools/search-files.js";
export * from "./tools/shell-exec.js";
export * from "./tools/write-file.js";

import type { Tool } from "@ai-agent/core";
import { editFileTool } from "./tools/edit-file.js";
import { listFilesTool } from "./tools/list-files.js";
import { readFileTool } from "./tools/read-file.js";
import { searchFilesTool } from "./tools/search-files.js";
import { shellExecTool } from "./tools/shell-exec.js";
import { writeFileTool } from "./tools/write-file.js";

/** All six built-ins, in the order the model sees them. */
export function builtinTools(): Tool[] {
  return [
    readFileTool(),
    listFilesTool(),
    searchFilesTool(),
    editFileTool(),
    writeFileTool(),
    shellExecTool(),
  ];
}
