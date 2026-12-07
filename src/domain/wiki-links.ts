export function wikiTargets(content: string): string[] {
  const values: string[] = [];
  const pattern = /\[\[([^\]|#]+)(?:#[^\]|]*)?(?:\|[^\]]*)?\]\]/g;
  for (const match of content.matchAll(pattern)) {
    // Embedded notes use ![[target]]. They are not journal links and must not
    // be treated as relationship edges. Avoid regex lookbehind here because
    // older iOS WebViews fail to parse the entire plugin bundle when it is used.
    if (match.index !== undefined && match.index > 0 && content[match.index - 1] === "!") continue;
    const value = match[1]?.trim();
    if (value) values.push(value);
  }
  return [...new Set(values)];
}
