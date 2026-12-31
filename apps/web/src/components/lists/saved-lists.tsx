'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { FileSpreadsheet, Loader2, Send } from 'lucide-react';
import type { ContactListSummaryDto } from '@leadmate/shared';
import { bnNumber, errorBn } from '@/lib/easy-email';
import { formatDate } from '@/lib/format-date';
import { contactListApi } from '@/lib/saved-list-api';

export function SavedLists({ initial }: { initial?: ContactListSummaryDto[] }) {
  const [lists, setLists] = useState<ContactListSummaryDto[] | null>(initial ?? null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!initial) contactListApi.list().then(setLists).catch((err) => setError(errorBn(err)));
  }, [initial]);

  return (
    <div lang="bn" className="max-w-4xl mx-auto space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <FileSpreadsheet className="w-8 h-8 text-emerald-400" />
        <div>
          <h1 className="text-2xl font-bold text-white">আমার Excel</h1>
          <p className="text-base text-slate-400">যেসব list দিয়ে email পাঠিয়েছেন, সব এখানে থাকে।</p>
        </div>
      </div>
      {error && <p role="alert" className="p-4 rounded-xl bg-rose-950/50 border border-rose-800 text-rose-100">{error}</p>}
      {!lists && !error && <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />}
      {lists?.length === 0 && (
        <p className="p-6 rounded-xl bg-slate-950/60 border border-slate-800 text-base text-slate-300">
          এখনো কোনো Excel নেই।{' '}
          <Link href="/send" className="text-indigo-300 underline">
            ইমেইল পাঠান
          </Link>{' '}
          page-এ একটা list দিলে সেটা এখানে save হবে।
        </p>
      )}
      <ul className="space-y-3">
        {lists?.map((l) => (
          <li key={l.id} className="flex flex-wrap items-center gap-3 p-4 rounded-xl bg-slate-950/60 border border-slate-800">
            <Link href={`/lists/${l.id}`} className="min-w-0 flex-1 group">
              <span className="block text-lg font-semibold text-white group-hover:text-indigo-300 break-words">{l.name}</span>
              <span className="block text-sm text-slate-400">
                {formatDate(l.createdAt)}
                {l.createdByName ? ` · ${l.createdByName}` : ''} · {bnNumber(l.rows)}টি লাইন
                {l.bounced > 0 && <span className="text-rose-300"> · {bnNumber(l.bounced)}টি bounce</span>}
              </span>
            </Link>
            <Link href={`/send?list=${l.id}`} className="px-4 py-2.5 rounded-xl bg-indigo-600 hover:bg-indigo-500 text-base font-semibold text-white inline-flex items-center gap-2">
              <Send className="w-4 h-4" /> আবার পাঠান
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}
