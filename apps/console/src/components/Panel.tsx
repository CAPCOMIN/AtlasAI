import { PropsWithChildren } from "react";

interface PanelProps extends PropsWithChildren {
  eyebrow: string;
  title: string;
  action?: string;
  tone?: "default" | "critical" | "accent";
}

export function Panel({
  eyebrow,
  title,
  action,
  tone = "default",
  children
}: PanelProps) {
  return (
    <section className={`panel panel--${tone}`}>
      <header className="panel__header">
        <div>
          <p className="panel__eyebrow">{eyebrow}</p>
          <h3>{title}</h3>
        </div>
        {action ? <span className="panel__action">{action}</span> : null}
      </header>
      {children}
    </section>
  );
}

