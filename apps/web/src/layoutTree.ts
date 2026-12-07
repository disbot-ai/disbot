/**
 * Orca-inspired recursive binary split-pane & tab-group layout model for Disbot.
 *
 * - Every leaf pane holds a tab group (AI chat, expanded Web/Software bar, or Diff).
 * - Leaves split horizontally (left | right) or vertically (top / bottom) with pinned ratios.
 * - Dragging a tab onto a leaf's center moves it into that tab group;
 *   dragging onto its right/bottom edge splits that leaf in-place.
 * - Empty leaves collapse automatically so the tree stays minimal and valid.
 */

export type TabItem =
  | { id: string; kind: "chat"; threadId: string }
  | { id: string; kind: "surface"; threadId: string; bindingId: string }
  | { id: string; kind: "diff"; threadId: string };

export interface LeafPane {
  type: "leaf";
  id: string;
  tabs: TabItem[];
  activeTabId: string | null;
  collapsed?: boolean;
}

export interface SplitPane {
  type: "split";
  id: string;
  direction: "horizontal" | "vertical";
  ratio: number; // 0.18 .. 0.82
  first: LayoutNode;
  second: LayoutNode;
}

export type LayoutNode = LeafPane | SplitPane;
export type DropZone = "center" | "right" | "bottom" | "left" | "top";

let seq = 1;
export function nextId(prefix: string): string {
  seq += 1;
  return `${prefix}_${Date.now().toString(36)}_${seq}`;
}

export function chatTabId(threadId: string): string {
  return `chat:${threadId}`;
}

export function surfaceTabId(bindingId: string): string {
  return `surf:${bindingId}`;
}

export function diffTabId(threadId: string): string {
  return `diff:${threadId}`;
}

export function createLeaf(tabs: TabItem[] = [], activeTabId?: string | null): LeafPane {
  return {
    type: "leaf",
    id: nextId("pane"),
    tabs,
    activeTabId: activeTabId ?? tabs[0]?.id ?? null,
    collapsed: false,
  };
}

export function getAllLeaves(node: LayoutNode | null): LeafPane[] {
  if (!node) return [];
  if (node.type === "leaf") return [node];
  return [...getAllLeaves(node.first), ...getAllLeaves(node.second)];
}

export function findLeaf(node: LayoutNode | null, leafId: string): LeafPane | null {
  if (!node) return null;
  if (node.type === "leaf") return node.id === leafId ? node : null;
  return findLeaf(node.first, leafId) ?? findLeaf(node.second, leafId);
}

export function findTabLocation(
  node: LayoutNode | null,
  tabId: string,
): { leafId: string; tab: TabItem } | null {
  if (!node) return null;
  if (node.type === "leaf") {
    const tab = node.tabs.find((t) => t.id === tabId);
    return tab ? { leafId: node.id, tab } : null;
  }
  return findTabLocation(node.first, tabId) ?? findTabLocation(node.second, tabId);
}

export function mapLeaves(node: LayoutNode, fn: (leaf: LeafPane) => LeafPane): LayoutNode {
  if (node.type === "leaf") return fn(node);
  return {
    ...node,
    first: mapLeaves(node.first, fn),
    second: mapLeaves(node.second, fn),
  };
}

export function pruneTree(node: LayoutNode | null): LayoutNode | null {
  if (!node) return null;
  if (node.type === "leaf") {
    return node.tabs.length === 0 ? null : node;
  }
  const first = pruneTree(node.first);
  const second = pruneTree(node.second);
  if (!first && !second) return null;
  if (!first) return second;
  if (!second) return first;
  return { ...node, first, second };
}

/**
 * Activate a tab if it already exists anywhere; otherwise add it to targetLeafId
 * (or split targetLeafId if splitDirection is provided).
 */
export function openTabInLayout(
  root: LayoutNode | null,
  tab: TabItem,
  opts?: { targetLeafId?: string | null; splitDirection?: "horizontal" | "vertical" },
): { root: LayoutNode; leafId: string } {
  // If tab already exists, activate it & uncollapse its leaf
  const existing = findTabLocation(root, tab.id);
  if (existing && root) {
    if (opts?.splitDirection && opts.targetLeafId && existing.leafId === opts.targetLeafId) {
      // Already in that leaf; keep focused
    }
    const next = mapLeaves(root, (leaf) =>
      leaf.id === existing.leafId ? { ...leaf, activeTabId: tab.id, collapsed: false } : leaf,
    );
    return { root: next, leafId: existing.leafId };
  }

  // Empty stage -> create single leaf
  if (!root) {
    const leaf = createLeaf([tab], tab.id);
    return { root: leaf, leafId: leaf.id };
  }

  const leaves = getAllLeaves(root);
  const targetId =
    (opts?.targetLeafId && findLeaf(root, opts.targetLeafId)?.id) || leaves[0]!.id;

  if (opts?.splitDirection) {
    const newLeaf = createLeaf([tab], tab.id);
    const replace = (n: LayoutNode): LayoutNode => {
      if (n.type === "leaf") {
        if (n.id !== targetId) return n;
        return {
          type: "split",
          id: nextId("split"),
          direction: opts.splitDirection!,
          ratio: 0.52,
          first: n,
          second: newLeaf,
        };
      }
      return { ...n, first: replace(n.first), second: replace(n.second) };
    };
    return { root: replace(root), leafId: newLeaf.id };
  }

  const next = mapLeaves(root, (leaf) =>
    leaf.id === targetId
      ? { ...leaf, tabs: [...leaf.tabs, tab], activeTabId: tab.id, collapsed: false }
      : leaf,
  );
  return { root: next, leafId: targetId };
}

export function setActiveTab(root: LayoutNode | null, leafId: string, tabId: string): LayoutNode | null {
  if (!root) return null;
  return mapLeaves(root, (leaf) =>
    leaf.id === leafId ? { ...leaf, activeTabId: tabId, collapsed: false } : leaf,
  );
}

export function toggleLeafCollapse(root: LayoutNode | null, leafId: string): LayoutNode | null {
  if (!root) return null;
  return mapLeaves(root, (leaf) =>
    leaf.id === leafId ? { ...leaf, collapsed: !leaf.collapsed } : leaf,
  );
}

export function closeTabInLayout(root: LayoutNode | null, tabId: string): LayoutNode | null {
  if (!root) return null;
  const cleaned = mapLeaves(root, (leaf) => {
    const idx = leaf.tabs.findIndex((t) => t.id === tabId);
    if (idx === -1) return leaf;
    const tabs = leaf.tabs.filter((t) => t.id !== tabId);
    let activeTabId = leaf.activeTabId;
    if (activeTabId === tabId) {
      activeTabId = tabs[Math.min(idx, tabs.length - 1)]?.id ?? null;
    }
    return { ...leaf, tabs, activeTabId };
  });
  return pruneTree(cleaned);
}

export function removeTabsByPredicate(
  root: LayoutNode | null,
  predicate: (tab: TabItem) => boolean,
): LayoutNode | null {
  if (!root) return null;
  const cleaned = mapLeaves(root, (leaf) => {
    const tabs = leaf.tabs.filter((t) => !predicate(t));
    if (tabs.length === leaf.tabs.length) return leaf;
    const activeStillExists = tabs.some((t) => t.id === leaf.activeTabId);
    return {
      ...leaf,
      tabs,
      activeTabId: activeStillExists ? leaf.activeTabId : (tabs[0]?.id ?? null),
    };
  });
  return pruneTree(cleaned);
}

export function updateSplitRatio(
  root: LayoutNode | null,
  splitId: string,
  ratio: number,
): LayoutNode | null {
  if (!root) return null;
  const clamped = Math.max(0.2, Math.min(0.8, ratio));
  const walk = (n: LayoutNode): LayoutNode => {
    if (n.type === "leaf") return n;
    if (n.id === splitId) return { ...n, ratio: clamped };
    return { ...n, first: walk(n.first), second: walk(n.second) };
  };
  return walk(root);
}

/**
 * Orca drag-and-drop tab action:
 * - center: move tab into targetLeaf's tab group
 * - right/left/bottom/top: split targetLeaf and place the dragged tab in the new sibling pane
 */
export function moveTabToDropZone(
  root: LayoutNode | null,
  tabId: string,
  targetLeafId: string,
  zone: DropZone,
): { root: LayoutNode | null; leafId: string | null } {
  if (!root) return { root: null, leafId: null };
  const loc = findTabLocation(root, tabId);
  if (!loc) return { root, leafId: null };

  // Dropping the sole tab onto its own pane is a no-op
  const sourceLeaf = findLeaf(root, loc.leafId);
  if (loc.leafId === targetLeafId && sourceLeaf && sourceLeaf.tabs.length <= 1) {
    return { root, leafId: targetLeafId };
  }

  // Dropping onto center of the same leaf simply activates it
  if (loc.leafId === targetLeafId && zone === "center") {
    return { root: setActiveTab(root, targetLeafId, tabId), leafId: targetLeafId };
  }

  // First remove from original leaf (keeping targetLeaf intact even if it was the source!)
  let working: LayoutNode = mapLeaves(root, (leaf) => {
    if (leaf.id !== loc.leafId) return leaf;
    const tabs = leaf.tabs.filter((t) => t.id !== tabId);
    const activeTabId =
      leaf.activeTabId === tabId ? (tabs[0]?.id ?? null) : leaf.activeTabId;
    return { ...leaf, tabs, activeTabId };
  });

  if (zone === "center") {
    working = mapLeaves(working, (leaf) =>
      leaf.id === targetLeafId
        ? { ...leaf, tabs: [...leaf.tabs, loc.tab], activeTabId: loc.tab.id, collapsed: false }
        : leaf,
    );
    return { root: pruneTree(working), leafId: targetLeafId };
  }

  const newLeaf = createLeaf([loc.tab], loc.tab.id);
  const direction: "horizontal" | "vertical" =
    zone === "left" || zone === "right" ? "horizontal" : "vertical";
  const placeFirst = zone === "left" || zone === "top";

  const splitAt = (n: LayoutNode): LayoutNode => {
    if (n.type === "leaf") {
      if (n.id !== targetLeafId) return n;
      return {
        type: "split",
        id: nextId("split"),
        direction,
        ratio: 0.5,
        first: placeFirst ? newLeaf : n,
        second: placeFirst ? n : newLeaf,
      };
    }
    return { ...n, first: splitAt(n.first), second: splitAt(n.second) };
  };

  return { root: pruneTree(splitAt(working)), leafId: newLeaf.id };
}
