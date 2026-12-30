/**
 * Text matched literally inside a RegExp built for a locator: fixture keys and summaries come from
 * the run, so their punctuation must never act as pattern syntax.
 */
export const literal = (text) => String(text).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
