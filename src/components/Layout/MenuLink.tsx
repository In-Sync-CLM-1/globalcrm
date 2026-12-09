import { forwardRef, useEffect, useRef } from "react";
import { Link, type LinkProps } from "react-router-dom";
import { useViewPermissions } from "@/hooks/useViewPermissions";
import { menuRegistry } from "@/lib/menuRegistry";

/** The section heading drawn above a menu link ("Operations", "Management" ...). */
function sectionOf(el: HTMLElement): string {
  let node: Element | null = el;
  while (node && node.tagName !== "NAV") {
    let sib = node.previousElementSibling;
    while (sib) {
      const p = sib.matches("div.pt-3") ? sib.querySelector("p") : null;
      if (p?.textContent) return p.textContent.trim();
      sib = sib.previousElementSibling;
    }
    node = node.parentElement;
  }
  return "Menu";
}

/** A side-menu link the View Controller can switch off for a person. */
export const MenuLink = forwardRef<HTMLAnchorElement, LinkProps>(function MenuLink(props, _ref) {
  const { isBlocked } = useViewPermissions();
  const ref = useRef<HTMLAnchorElement>(null);
  const path = typeof props.to === "string" ? props.to.split("?")[0] : "";

  useEffect(() => {
    const el = ref.current;
    if (!el || !path) return;
    const all = Array.from(el.closest("nav")?.querySelectorAll("a") ?? []);
    menuRegistry.add({ path, label: (el.textContent ?? "").trim() || path, section: sectionOf(el), order: all.indexOf(el) });
  });

  if (path && isBlocked(path)) return null;
  return <Link ref={ref} {...props} />;
});
