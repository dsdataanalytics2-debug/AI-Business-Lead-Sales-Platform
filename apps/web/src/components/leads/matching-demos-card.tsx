'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { Library, ExternalLink, Copy, Check, Paperclip, Loader2 } from 'lucide-react';
import type { DemoLibraryMatchDto } from '@leadmate/shared';
import { demoLibraryApi } from '@/lib/demo-library-api';
import { getSafeExternalUrl } from '@/lib/safe-url';
import { copyText, languageLabel } from '@/components/demos/demo-library-panel';

/** Window event the Sales Assistant card listens for, to attach a demo to the next draft. */
export const ATTACH_DEMO_EVENT = 'leadmate:attach-demo';

export interface AttachDemoDetail {
  id: string;
  title: string;
  url: string;
}

export function attachDemoToDraft(detail: AttachDemoDetail): void {
  window.dispatchEvent(new CustomEvent<AttachDemoDetail>(ATTACH_DEMO_EVENT, { detail }));
}

interface MatchingDemosCardProps {
  leadId: string;
  canAttach?: boolean;
  /** For tests and server rendering. */
  initialMatches?: DemoLibraryMatchDto[];
}

/** Demos from the Demo Library that fit this lead's industry and language. */
export function MatchingDemosCard({ leadId, canAttach = false, initialMatches }: MatchingDemosCardProps) {
  const [matches, setMatches] = useState<DemoLibraryMatchDto[]>(initialMatches ?? []);
  const [isLoading, setIsLoading] = useState(initialMatches === undefined);
  const [error, setError] = useState<{ message: string; suppressed: boolean } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [attachedId, setAttachedId] = useState<string | null>(null);

  useEffect(() => {
    if (initialMatches !== undefined) return;
    let cancelled = false;
    setIsLoading(true);
    demoLibraryApi
      .matchForLead(leadId)
      .then((res) => {
        if (!cancelled) setMatches(res.matches);
      })
      .catch((err: any) => {
        if (!cancelled) {
          setError({
            message: err?.message || 'Could not load demos',
            suppressed: err?.code === 'SUPPRESSED_CONTACT'
          });
        }
      })
      .finally(() => {
        if (!cancelled) setIsLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [leadId, initialMatches]);

  const handleCopy = async (demo: DemoLibraryMatchDto) => {
    if (await copyText(demo.demoUrl)) {
      setCopiedId(demo.id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleAttach = (demo: DemoLibraryMatchDto) => {
    attachDemoToDraft({ id: demo.id, title: demo.title, url: demo.demoUrl });
    setAttachedId(demo.id);
  };

  return (
    <section aria-labelledby="matching-demos-title" className="p-5 rounded-xl bg-slate-950/60 border border-slate-800 space-y-3">
      <div className="flex items-center justify-between">
        <h2 id="matching-demos-title" className="text-sm font-semibold text-slate-100 flex items-center gap-2">
          <Library className="w-4 h-4 text-cyan-400" /> Demos for this customer
        </h2>
        <Link href="/demos" className="text-[11px] text-cyan-400 hover:text-cyan-300">
          Demo Library
        </Link>
      </div>

      {isLoading ? (
        <p className="text-xs text-slate-400 flex items-center gap-2">
          <Loader2 className="w-3.5 h-3.5 animate-spin" /> Finding demos...
        </p>
      ) : error ? (
        <p role="alert" className={`text-xs ${error.suppressed ? 'text-amber-300' : 'text-rose-300'}`}>
          {error.suppressed ? 'This contact is on the suppression list, so no demo can be shared.' : error.message}
        </p>
      ) : matches.length === 0 ? (
        <p className="text-xs text-slate-400">
          No demo fits this customer yet. Add one in the Demo Library and tag the industries it suits.
        </p>
      ) : (
        <ul className="space-y-2">
          {matches.map((demo) => {
            const link = getSafeExternalUrl(demo.demoUrl);
            return (
              <li key={demo.id} className="p-3 rounded-lg bg-slate-900/60 border border-slate-800 space-y-2">
                <div>
                  <p className="text-xs font-semibold text-white">{demo.title}</p>
                  <p className="text-[11px] text-slate-400">
                    {demo.productName ?? 'General'} · {languageLabel(demo.language)} · {demo.matchReasons.join(', ')}
                  </p>
                </div>
                <div className="flex flex-wrap gap-1.5">
                  {link && (
                    <a
                      href={link.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2 py-1 text-[11px] rounded-md bg-cyan-500/10 text-cyan-300 border border-cyan-500/20 flex items-center gap-1"
                    >
                      <ExternalLink className="w-3 h-3" /> Preview
                    </a>
                  )}
                  <button
                    onClick={() => handleCopy(demo)}
                    className="px-2 py-1 text-[11px] rounded-md bg-slate-800 text-slate-200 border border-slate-700 flex items-center gap-1"
                  >
                    {copiedId === demo.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {copiedId === demo.id ? 'Copied' : 'Copy link'}
                  </button>
                  {canAttach && (
                    <button
                      onClick={() => handleAttach(demo)}
                      className="px-2 py-1 text-[11px] rounded-md bg-indigo-600/80 hover:bg-indigo-500 text-white flex items-center gap-1"
                    >
                      <Paperclip className="w-3 h-3" />
                      {attachedId === demo.id ? 'Attached to next draft' : 'Use in next draft'}
                    </button>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
