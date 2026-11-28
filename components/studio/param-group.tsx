"use client";

import * as React from "react";
import { Folder } from "dialkit";

export function ParamGroup({
  title,
  children,
  defaultOpen = true,
}: {
  title: string;
  children: React.ReactNode;
  defaultOpen?: boolean;
}) {
  if (!title) {
    return <div className="space-y-1.5">{children}</div>;
  }
  return (
    <Folder title={title} defaultOpen={defaultOpen} inline>
      <div className="space-y-1.5">{children}</div>
    </Folder>
  );
}
