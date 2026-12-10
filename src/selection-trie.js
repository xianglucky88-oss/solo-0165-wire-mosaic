export function buildTrie(paths) {
  const root = { children: new Map(), terminal: null, parent: null };
  let order = 0;
  for (const path of paths) {
    let node = root;
    for (const segment of path) {
      let next = node.children.get(segment);
      if (!next) {
        next = { children: new Map(), terminal: null, parent: node };
        node.children.set(segment, next);
      }
      node = next;
    }
    (node.terminal ??= []).push({ path, node, order: order++ });
  }
  return root;
}

export function trieChild(node, key) {
  return node ? node.children.get(key) ?? null : null;
}
