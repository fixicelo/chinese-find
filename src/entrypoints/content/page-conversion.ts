/**
 * @fileoverview A service module for converting the entire page's text content
 * between Traditional and Simplified Chinese.
 */

import { converters, ensureConverter } from "../../shared/converter-logic";
import { getShadowRootOf } from "./shadow-dom";

/** Subtrees whose text must not be converted. */
const CONVERSION_SKIPPED_TAGS = new Set([
  "SCRIPT",
  "STYLE",
  "NOSCRIPT",
  "TEMPLATE",
  "TEXTAREA",
  "CODE",
  "PRE",
]);

/**
 * Recursively collects convertible text nodes, descending into shadow roots.
 */
function collectTextNodes(root: Node, out: Text[]): void {
  const walker = document.createTreeWalker(
    root,
    NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT,
    {
      acceptNode: (node) => {
        if (node.nodeType === Node.ELEMENT_NODE) {
          const el = node as Element;
          if (
            CONVERSION_SKIPPED_TAGS.has(el.tagName) ||
            el.id === "chinese-find-highlight-container"
          ) {
            return NodeFilter.FILTER_REJECT;
          }
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    },
  );

  let node = walker.nextNode();
  while (node) {
    if (node.nodeType === Node.ELEMENT_NODE) {
      const shadow = getShadowRootOf(node as Element);
      if (shadow) collectTextNodes(shadow, out);
    } else {
      out.push(node as Text);
    }
    node = walker.nextNode();
  }
}

/**
 * Original text for every node the current page conversion touched. Holding
 * the first value seen is what makes an undo possible after several
 * conversions: converting Traditional → Simplified → Traditional still
 * restores the page that existed before the first click.
 */
let conversionSnapshot: Map<Text, string> | null = null;

/** Whether a conversion of this page can still be undone. */
export function canUndoPageConversion(): boolean {
  return conversionSnapshot !== null && conversionSnapshot.size > 0;
}

/**
 * Restores every text node touched by {@link convertPage} to the value it had
 * before the first conversion.
 *
 * @returns False when there is nothing to undo.
 */
export function undoPageConversion(): boolean {
  if (conversionSnapshot === null || conversionSnapshot.size === 0) {
    return false;
  }

  let restored = 0;
  for (const [node, value] of conversionSnapshot) {
    // An SPA may have replaced the node since the conversion; writing to a
    // detached node restores nothing the user can see.
    if (node.isConnected === false) continue;
    node.nodeValue = value;
    restored++;
  }
  conversionSnapshot = null;
  return restored > 0;
}

/**
 * Converts all text nodes in the document body (including shadow trees) to
 * either Simplified or Traditional Chinese.
 *
 * @param target The target script, either 'simplified' or 'traditional'.
 *
 * @remarks
 * Text inside the following elements is skipped to avoid breaking
 * functionality or displaying code incorrectly:
 * - The extension's highlight container (`#chinese-find-highlight-container`)
 * - `<script>`, `<style>`, `<noscript>`, `<template>`
 * - `<textarea>`, `<code>`, `<pre>`
 */
export async function convertPage(
  target: "simplified" | "traditional",
): Promise<void> {
  const key = target === "simplified" ? "s" : "t";
  await ensureConverter(key);

  const converter = converters[key];
  if (!converter) {
    console.error("[ChineseFind] Converter not available");
    return;
  }

  const nodes: Text[] = [];
  collectTextNodes(document.body, nodes);

  if (conversionSnapshot === null) {
    conversionSnapshot = new Map();
  }

  // Convert each node's value, keeping the value it had before this page's
  // first conversion so undo can put it back. Only nodes whose text actually
  // changes are written or snapshotted: rewriting unchanged nodes would
  // invalidate layout across the whole page and pin every text node (and its
  // original string) in memory until undo.
  for (const node of nodes) {
    const value = node.nodeValue;
    if (!value) continue;
    const converted = converter.convert(value);
    if (converted === value) continue;
    if (conversionSnapshot.has(node) === false) {
      conversionSnapshot.set(node, value);
    }
    node.nodeValue = converted;
  }
}
