'use client';

import React from 'react';
import { AppShell } from '@/components/layout/app-shell';
import { SavedLists } from '@/components/lists/saved-lists';

/** /lists: every Excel or pasted list that was used to send email. */
export default function SavedListsPage() {
  return (
    <AppShell>
      <SavedLists />
    </AppShell>
  );
}
