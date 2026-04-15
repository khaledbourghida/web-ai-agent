// files.js — Recursive directory reader for the workspace file tree
import fs from 'fs/promises';
import path from 'path';

const IGNORE_DIRS = ['node_modules', '.git', '.next', 'dist', 'build', '.cache'];

/**
 * Recursively scans a directory and returns a structured tree layout.
 * Limits depth to 10 by default to prevent infinite loops or massive memory usage.
 */
export async function getDirectoryTree(dirPath, currentDepth = 0, maxDepth = 10) {
  if (currentDepth > maxDepth) return [];

  try {
    const entries = await fs.readdir(dirPath, { withFileTypes: true });
    
    // Sort directories first, then files alphabetically
    const sorted = entries.sort((a, b) => {
      if (a.isDirectory() && !b.isDirectory()) return -1;
      if (!a.isDirectory() && b.isDirectory()) return 1;
      return a.name.localeCompare(b.name);
    });

    const children = [];

    for (const entry of sorted) {
      if (entry.isDirectory()) {
        if (IGNORE_DIRS.includes(entry.name)) continue;
        
        const fullPath = path.join(dirPath, entry.name);
        const subChildren = await getDirectoryTree(fullPath, currentDepth + 1, maxDepth);
        children.push({
          type: 'dir',
          name: entry.name,
          path: fullPath,
          children: subChildren
        });
      } else if (entry.isFile()) {
        const fullPath = path.join(dirPath, entry.name);
        children.push({
          type: 'file',
          name: entry.name,
          path: fullPath
        });
      }
    }

    return children;
  } catch (err) {
    console.error(`Failed to read directory ${dirPath}:`, err);
    return [];
  }
}
