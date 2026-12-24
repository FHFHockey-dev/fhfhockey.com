import { useEffect, type RefObject } from "react";

const width = (node: Element) => Math.max((node as HTMLElement).offsetWidth, node.scrollWidth);
/** The room a title bar's parts need side by side. Every part counts at its own size; a figure that may shorten its name
 * counts at its least width, and the message area at the least its messages need, which is none while it is empty. */
export function roomNeeded(bar: HTMLElement): number {
  const shown = (node: Element) => node.getClientRects().length > 0 && getComputedStyle(node).position !== "absolute";
  const row = (box: Element, parts: Element[]) => parts.reduce((sum, part) => sum + (getComputedStyle(part).flexShrink === "0" ? width(part) : parseFloat(getComputedStyle(part).minWidth) || width(part)), 0)
    + Math.max(0, parts.length - 1) * (parseFloat(getComputedStyle(box).columnGap) || 0);
  const need = (part: Element): number => {
    if (part.matches("[data-bar=status]")) return parseFloat(getComputedStyle(part).minWidth) || 0;
    if (part.matches("[data-bar=figures]")) return [...part.children].filter(shown).reduce((sum, child) => sum + (child.matches("section") ? row(child, [...child.children].filter(shown)) : width(child)), 0);
    return part.matches("[data-bar=actions]") ? row(part, [...part.children].filter(shown)) : width(part);
  };
  const parts = [...bar.children].filter(shown);
  return parts.reduce((sum, part) => sum + need(part), 0) + Math.max(0, parts.length - 1) * (parseFloat(getComputedStyle(bar).columnGap) || 0);
}
/** Marks the bar `data-crowded` while its parts don't fit on one line, so the figures take a row of their own instead of
 * running into the buttons (TJ #522). What it reads doesn't depend on the mark, so the bar never flips back and forth. */
export function useCrowdedBar(ref: RefObject<HTMLElement>, enabled: boolean) {
  useEffect(() => {
    const bar = ref.current;
    if (!bar || !enabled || typeof ResizeObserver === "undefined") { bar?.removeAttribute("data-crowded"); return; }
    const measure = () => { const style = getComputedStyle(bar), room = bar.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight); bar.toggleAttribute("data-crowded", roomNeeded(bar) > room + 0.5); };
    const sizes = new ResizeObserver(measure), watch = () => { sizes.disconnect(); for (const part of [bar, ...bar.children, ...bar.querySelectorAll("[data-bar=figures] *, [data-bar=actions] > *")]) sizes.observe(part); measure(); };
    const parts = new MutationObserver(watch); parts.observe(bar, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden"] }); watch();
    return () => { sizes.disconnect(); parts.disconnect(); bar.removeAttribute("data-crowded"); };
  }, [ref, enabled]);
}
