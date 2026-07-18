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

  // Convert each node's value.
  for (const node of nodes) {
    if (node.nodeValue) {
      node.nodeValue = converter.convert(node.nodeValue);
    }
  }
}
