import React from "react";
import { jiraTicketUrl } from "../utils/jira";

/**
 * A ticket as a link when it can be one, plain text when it can't.
 * `stopPropagation` because the link can sit inside a clickable row.
 */
export const JiraLink: React.FC<{ ticket: string; className?: string }> = ({ ticket, className }) => {
  const href = jiraTicketUrl(ticket);
  if (!href) return <>{ticket}</>;
  return (
    <a
      className={className ?? "jira-link"}
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      aria-label={`Open ${ticket} in Jira`}
      onClick={(e) => e.stopPropagation()}
    >
      {ticket}
    </a>
  );
};
