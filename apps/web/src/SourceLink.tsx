import { ArrowUpRight } from "lucide-react";
import { safeLink } from "./presentation";

export function SourceLink({
  url,
  children = "Открыть источник",
}: {
  url?: string | null | undefined;
  children?: string;
}) {
  const href = safeLink(url);
  return href ? (
    <a
      className="source-link"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
    >
      {children}
      <ArrowUpRight size={15} aria-hidden />
    </a>
  ) : null;
}
