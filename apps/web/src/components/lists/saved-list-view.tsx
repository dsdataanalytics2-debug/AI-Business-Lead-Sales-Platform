'use client';

/** One saved Excel: its rows as they were in the file, and what happened to each address. */
import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ArrowLeft, Download, Loader2, Pencil, Send, Trash2 } from 'lucide-react';
import { Permissions, type ContactListDetailDto, type ContactListEntryDto, type ContactListState } from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';
import { REJECT_REASON_BN, bnNumber, errorBn } from '@/lib/easy-email';
import { formatDate } from '@/lib/format-date';
import { contactListApi } from '@/lib/saved-list-api';

type Tab = ContactListState | 'ALL';
const TABS: { key: Tab; label: string }[] = [
  { key: 'ACTIVE', label: 'পাঠানো যাবে' },
  { key: 'BOUNCED', label: 'Bounce' },
  { key: 'STOPPED', label: 'আর email চান না' },
  { key: 'SKIPPED', label: 'বাদ' },
  { key: 'ALL', label: 'সব' }
];

/** What to show in the "Email" column of a row. */
export function rowStatusBn(e: Pick<ContactListEntryDto, 'state' | 'reason' | 'lastEmail'>): { text: string; tone: string } {
  if (e.state === 'BOUNCED') return { text: 'Bounce: এই ঠিকানা কাজ করে না', tone: 'text-rose-300' };
  if (e.state === 'STOPPED') return { text: 'আর email চান না', tone: 'text-amber-200' };
  if (e.state === 'SKIPPED') return { text: `বাদ: ${REJECT_REASON_BN[e.reason ?? ''] ?? e.reason ?? ''}`, tone: 'text-slate-400' };
  if (!e.lastEmail) return { text: 'এখনো email যায়নি', tone: 'text-slate-400' };
  const sent = formatDate(e.lastEmail.sentAt, { day: 'numeric', month: 'short', year: 'numeric' });
  if (e.lastEmail.repliedAt) return { text: `উত্তর দিয়েছেন (email গেছে ${sent})`, tone: 'text-emerald-300' };
  if (e.lastEmail.status === 'BOUNCED') return { text: `${sent}: সাময়িক সমস্যায় ফেরত এসেছে`, tone: 'text-amber-200' };
  return { text: `Email গেছে ${sent}`, tone: 'text-sky-300' };
}

export function SavedListTable({ list }: { list: ContactListDetailDto }) {
  if (list.entries.length === 0) return <p className="p-6 text-base text-slate-400">এখানে কেউ নেই।</p>;
  return (
    <div className="overflow-x-auto rounded-xl border border-slate-800">
      <table className="w-full text-sm text-left">
        <thead className="bg-slate-900 text-slate-300">
          <tr>
            <th className="px-3 py-2">#</th>
            <th className="px-3 py-2">অবস্থা</th>
            {list.columns.map((c, i) => (
              <th key={i} className="px-3 py-2 whitespace-nowrap">
                {c}
              </th>
            ))}
          </tr>
        </thead>
        <tbody className="divide-y divide-slate-800">
          {list.entries.map((e) => {
            const status = rowStatusBn(e);
            return (
              <tr key={e.rowNumber} className="text-slate-200">
                <td className="px-3 py-2 text-slate-500">{bnNumber(e.rowNumber)}</td>
                <td className={`px-3 py-2 min-w-[12rem] ${status.tone}`}>
                  {status.text}
                  {e.detail && <span className="block text-xs text-slate-500">{e.detail}</span>}
                </td>
                {list.columns.map((_, i) => (
                  <td key={i} className="px-3 py-2 max-w-xs truncate" title={e.cells[i]}>
                    {e.cells[i]}
                  </td>
                ))}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

const button = 'px-4 py-2.5 rounded-xl text-base inline-flex items-center gap-2 disabled:opacity-40';

export function SavedListView({ id }: { id: string }) {
  const router = useRouter();
  const { hasPermission } = useAuth();
  const [tab, setTab] = useState<Tab>('ALL');
  const [page, setPage] = useState(1);
  const [list, setList] = useState<ContactListDetailDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    setLoading(true);
    contactListApi
      .get(id, tab, page)
      .then((l) => {
        if (!active) return;
        setList(l);
        setError(null);
      })
      .catch((err) => active && setError(errorBn(err)))
      .finally(() => active && setLoading(false));
    return () => {
      active = false;
    };
  }, [id, tab, page]);

  async function rename() {
    const name = window.prompt('নতুন নাম লিখুন', list?.name)?.trim();
    if (!name || !list) return;
    try {
      await contactListApi.rename(id, name);
      setList({ ...list, name });
    } catch (err) {
      setError(errorBn(err));
    }
  }

  async function remove() {
    if (!window.confirm('এই Excel মুছে ফেলবেন? Contact আর পাঠানো email-এর হিসাব থেকে যাবে, শুধু এই list-টা মুছবে।')) return;
    try {
      await contactListApi.remove(id);
      router.push('/lists');
    } catch (err) {
      setError(errorBn(err));
    }
  }

  const total = list ? Object.values(list.counts).reduce((a, b) => a + b, 0) : 0;
  return (
    <div lang="bn" className="space-y-5">
      <Link href="/lists" className="text-base text-slate-400 hover:text-slate-200 inline-flex items-center gap-1">
        <ArrowLeft className="w-4 h-4" /> আমার Excel
      </Link>
      {error && <p role="alert" className="p-4 rounded-xl bg-rose-950/50 border border-rose-800 text-rose-100">{error}</p>}
      {!list && loading && <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />}
      {list && (
        <>
          <div className="flex flex-wrap items-center gap-3">
            <div className="min-w-0 flex-1">
              <h1 className="text-2xl font-bold text-white break-words">{list.name}</h1>
              <p className="text-sm text-slate-400">{formatDate(list.createdAt)}</p>
            </div>
            <button type="button" onClick={rename} className={`${button} bg-slate-800 hover:bg-slate-700 text-slate-200`}>
              <Pencil className="w-4 h-4" /> নাম বদলান
            </button>
            {hasPermission(Permissions.LEADS_EXPORT) && (
              <a href={contactListApi.exportUrl(id)} className={`${button} bg-slate-800 hover:bg-slate-700 text-slate-200`}>
                <Download className="w-4 h-4" /> Download
              </a>
            )}
            <button type="button" onClick={remove} className={`${button} bg-slate-800 hover:bg-rose-900 text-slate-200`}>
              <Trash2 className="w-4 h-4" /> মুছুন
            </button>
            {list.counts.ACTIVE > 0 && (
              <Link href={`/send?list=${id}`} className={`${button} bg-indigo-600 hover:bg-indigo-500 font-semibold text-white`}>
                <Send className="w-4 h-4" /> {bnNumber(list.counts.ACTIVE)} জনকে আবার পাঠান
              </Link>
            )}
          </div>
          <div role="tablist" className="flex flex-wrap gap-2">
            {TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={tab === t.key}
                onClick={() => {
                  setTab(t.key);
                  setPage(1);
                }}
                className={`px-4 py-2 rounded-xl text-base ${tab === t.key ? 'bg-indigo-600 text-white' : 'bg-slate-900 text-slate-300 hover:bg-slate-800'}`}
              >
                {t.label} ({bnNumber(t.key === 'ALL' ? total : list.counts[t.key])})
              </button>
            ))}
          </div>
          <p className="text-sm text-slate-400">Download করলে শুধু "পাঠানো যাবে" অংশটা আসে। Bounce আর বাদ পড়াগুলো আসে না।</p>
          <div className={loading ? 'opacity-50' : ''}>
            <SavedListTable list={list} />
          </div>
          {list.totalPages > 1 && (
            <div className="flex items-center gap-3 text-base text-slate-300">
              <button type="button" disabled={page <= 1 || loading} onClick={() => setPage(page - 1)} className={`${button} bg-slate-800`}>
                আগের
              </button>
              {bnNumber(list.page)} / {bnNumber(list.totalPages)}
              <button type="button" disabled={page >= list.totalPages || loading} onClick={() => setPage(page + 1)} className={`${button} bg-slate-800`}>
                পরের
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
