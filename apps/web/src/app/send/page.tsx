'use client';

import React, { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { Loader2 } from 'lucide-react';
import { Permissions } from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';
import { AppShell } from '@/components/layout/app-shell';
import { SenderWarning } from '@/components/easy/sender-warning';
import { EasyEmailWizard } from '@/components/easy/easy-email-wizard';

/** /send: the easy way. Give a list, write one email, look, send. */
export default function SendEmailPage() {
  const { isAuthenticated, isLoading, hasPermission } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (!isLoading && !isAuthenticated) router.push('/login');
  }, [isLoading, isAuthenticated, router]);

  if (isLoading || !isAuthenticated) {
    return (
      <div className="flex h-screen w-screen items-center justify-center bg-slate-950">
        <Loader2 className="w-6 h-6 text-indigo-400 animate-spin" />
      </div>
    );
  }

  const allowed = hasPermission(Permissions.CAMPAIGNS_MANAGE) && hasPermission(Permissions.LEADS_WRITE);
  return (
    <AppShell>
      {allowed ? (
        <>
          <div className="max-w-3xl mx-auto">
            <SenderWarning />
          </div>
          <EasyEmailWizard canSend={hasPermission(Permissions.OUTREACH_MANAGE)} />
        </>
      ) : (
        <p lang="bn" className="max-w-2xl mx-auto p-6 rounded-xl bg-amber-950/40 border border-amber-800/60 text-amber-100">
          Email পাঠানোর অনুমতি আপনার account-এ নেই। Manager-কে বলুন।
        </p>
      )}
    </AppShell>
  );
}
