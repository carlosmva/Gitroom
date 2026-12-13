export interface FileTreeNode<T extends { path: string }> {
  /** Display name; chains of single-child folders are joined ("src/app"). */
  name: string;
  /** Full repo-relative path; unique key for folders and files. */
  path: string;
  dir: boolean;
  children: FileTreeNode<T>[];
  /** The entry for a file node; null for folders. */
  entry: T | null;
  /** Every file entry at or below this node. */
  files: T[];
}

export interface FileTreeRow<T extends { path: string }> {
  node: FileTreeNode<T>;
  depth: number;
}

const byName = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

export function buildFileTree<T extends { path: string }>(entries: readonly T[]): FileTreeNode<T>[] {
  const root: FileTreeNode<T> = { name: '', path: '', dir: true, children: [], entry: null, files: [] };
  const folders = new Map<string, FileTreeNode<T>>([['', root]]);

  for (const entry of entries) {
    const parts = entry.path.split('/');
    let parent = root;
    root.files.push(entry);
    for (let index = 0; index < parts.length - 1; index += 1) {
      const path = parts.slice(0, index + 1).join('/');
      let folder = folders.get(path);
      if (!folder) {
        folder = { name: parts[index], path, dir: true, children: [], entry: null, files: [] };
        folders.set(path, folder);
        parent.children.push(folder);
      }
      folder.files.push(entry);
      parent = folder;
    }
    parent.children.push({ name: parts[parts.length - 1], path: entry.path, dir: false, children: [], entry, files: [entry] });
  }

  // Folders are inserted parent-first; finish children before a parent copies them while merging chains.
  for (const folder of [...folders.values()].reverse()) sortAndCompress(folder);
  return root.children;
}

/** Visible rows, depth-first, skipping the contents of collapsed folders. */
export function flattenFileTree<T extends { path: string }>(
  nodes: readonly FileTreeNode<T>[],
  collapsed: ReadonlySet<string>,
  depth = 0,
  rows: FileTreeRow<T>[] = [],
): FileTreeRow<T>[] {
  for (const node of nodes) {
    rows.push({ node, depth });
    if (node.dir && !collapsed.has(node.path)) flattenFileTree(node.children, collapsed, depth + 1, rows);
  }
  return rows;
}

function sortAndCompress<T extends { path: string }>(folder: FileTreeNode<T>): void {
  folder.children = folder.children.map((child) => {
    let node = child;
    while (node.dir && node.children.length === 1 && node.children[0].dir) {
      const only = node.children[0];
      node = { ...only, name: `${node.name}/${only.name}` };
    }
    return node;
  });
  folder.children.sort((a, b) => (a.dir === b.dir ? byName.compare(a.name, b.name) : a.dir ? -1 : 1));
}
