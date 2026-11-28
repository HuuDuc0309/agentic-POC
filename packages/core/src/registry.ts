/**
 * The agent's toolset as a single object.
 *
 * Phase 1 passed an array to the loop and built a `Map` inside the constructor.
 * That is enough for two tools and breaks in three predictable ways:
 *
 *   1. **Duplicates are invisible.** Two tools named `read_file` and a `Map` keeps
 *      the last one, so half the agent sees one schema and the loop runs the
 *      other. The model is told the wrong thing and nobody notices.
 *   2. **There is no single place to ask "what does this agent have".** Phase 5
 *      needs a subset per permission profile, Phase 7 mixes in MCP tools, Phase 11
 *      gives a subagent fewer tools than its parent. Each of those is a query
 *      against a toolset, not a new array.
 *   3. **The specs sent to the model are rebuilt every turn** by mapping over an
 *      array, so a filter applied at one call site silently does not apply at the
 *      next.
 *
 * A registry is small, but it is where "which tools exist" is decided once.
 */

import { type Tool, type ToolSpec, toolSpecOf } from "./tools.js";

/**
 * What a model-facing tool name may look like. Enforced at registration because
 * a bad name is not a runtime failure: it becomes a schema the model cannot call
 * reliably, and the symptom shows up much later as "the agent never uses grep".
 */
const NAME_PATTERN = /^[a-z0-9_]{1,64}$/;

export class ToolRegistry {
  private readonly byName = new Map<string, Tool>();
  private frozenSpecs: ToolSpec[] | null = null;

  constructor(tools: Iterable<Tool> = []) {
    for (const tool of tools) this.register(tool);
  }

  /** Adding after the first `specs()` call invalidates the cached list. */
  register(tool: Tool): this {
    if (!NAME_PATTERN.test(tool.name)) {
      throw new Error(
        `invalid tool name "${tool.name}": use lowercase letters, digits and underscores (1-64 chars)`,
      );
    }
    if (this.byName.has(tool.name)) {
      throw new Error(`duplicate tool name "${tool.name}"`);
    }
    if (tool.description.trim() === "") {
      throw new Error(`tool "${tool.name}" has no description; the model cannot choose it`);
    }
    this.byName.set(tool.name, tool);
    this.frozenSpecs = null;
    return this;
  }

  /** `unregister` exists for Phase 11 (a subagent sees a narrower toolset). */
  unregister(name: string): boolean {
    const removed = this.byName.delete(name);
    if (removed) this.frozenSpecs = null;
    return removed;
  }

  get(name: string): Tool | undefined {
    return this.byName.get(name);
  }

  has(name: string): boolean {
    return this.byName.has(name);
  }

  get size(): number {
    return this.byName.size;
  }

  names(): string[] {
    return [...this.byName.keys()];
  }

  list(): Tool[] {
    return [...this.byName.values()];
  }

  /**
   * Exactly what goes on the wire, in registration order.
   *
   * Cached: this array is rebuilt on every model call by the loop, and a tool run
   * that spans many turns would otherwise re-project every schema each time. The
   * cache is dropped on mutation, so it can never describe a toolset that no
   * longer exists.
   */
  specs(): ToolSpec[] {
    if (this.frozenSpecs === null) {
      this.frozenSpecs = this.list().map(toolSpecOf);
    }
    return this.frozenSpecs;
  }

  /** A registry restricted to `names`. Unknown names are an error, not ignored. */
  subset(names: string[]): ToolRegistry {
    const subset = new ToolRegistry();
    for (const name of names) {
      const tool = this.byName.get(name);
      if (tool === undefined) throw new Error(`no such tool: "${name}"`);
      subset.register(tool);
    }
    return subset;
  }
}
