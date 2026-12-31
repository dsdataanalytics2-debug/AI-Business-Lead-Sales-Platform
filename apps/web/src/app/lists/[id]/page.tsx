'use client';

import React from 'react';
import { useParams } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { SavedListView } from '@/components/lists/saved-list-view';

export default function SavedListPage() {
  const { id } = useParams<{ id: string }>();
  return (
    <AppShell>
      <SavedListView key={id} id={id} />
    </AppShell>
  );
}
