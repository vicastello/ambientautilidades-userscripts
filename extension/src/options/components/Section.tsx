/**
 * Volt — Section (Options).
 * Consistent section shell: title, description, divider, content area, optional footer.
 * Each section gets an <section> + <h2> for AT navigation.
 */

import { type ReactNode } from 'react';

interface SectionProps {
  id: string;
  title: string;
  description?: string;
  footer?: ReactNode;
  children: ReactNode;
}

export function Section({ id, title, description, footer, children }: SectionProps) {
  return (
    <section
      id={id}
      aria-labelledby={`${id}-title`}
      className="rounded-volt-lg border border-volt-border bg-volt-surface shadow-volt-md"
    >
      <header className="px-6 pt-5">
        <h2
          id={`${id}-title`}
          className="text-volt-xl font-semibold text-volt-text"
        >
          {title}
        </h2>
        {description && (
          <p className="mt-1 text-volt-sm text-volt-text-dim">{description}</p>
        )}
      </header>
      <div
        aria-hidden="true"
        className="mx-6 mt-4 border-t border-volt-border"
      />
      <div className="px-6 py-5">{children}</div>
      {footer && (
        <>
          <div aria-hidden="true" className="mx-6 border-t border-volt-border" />
          <footer className="flex flex-wrap items-center justify-end gap-3 px-6 py-4">
            {footer}
          </footer>
        </>
      )}
    </section>
  );
}
