'use client';

import React, { useState, useEffect } from 'react';
import { useParams, useRouter } from 'next/navigation';
import Link from 'next/link';
import {
  Target,
  Package,
  MapPin,
  Building2,
  Phone,
  Globe,
  CheckCircle2,
  AlertCircle,
  Loader2,
  RefreshCw,
  ArrowLeft,
  Sparkles,
  ExternalLink,
  Users,
  Search,
  Filter,
  Download,
  ShieldCheck,
  HelpCircle,
  BookmarkPlus,
  Award,
  History,
  Mail,
  ChevronDown,
  ChevronUp,
  Flame,
  ShieldAlert,
  Send,
  FileEdit,
  ThumbsUp,
  ThumbsDown,
  Check,
  X,
  MessageSquare,
  DollarSign,
  AlertTriangle
} from 'lucide-react';
import {
  type SalesMissionDetailDto,
  type SalesMissionBuyerDto,
  type DiscoveryRunMetrics,
  SalesMissionStatus,
  SalesMissionGoal,
  MissionBuyerStatus,
  SALES_MISSION_GOAL_LABELS
} from '@leadmate/shared';
import { AppShell } from '@/components/layout/app-shell';
import { apiClient } from '@/lib/api-client';
import { buildCsv, downloadCsv } from '@/lib/csv';
import { BULK_SAVE_MAX, isBulkSelectable, runBulk, type BulkItemResult } from '@/lib/bulk-save';

export default function SalesMissionDetailPage() {
  const params = useParams();
  const router = useRouter();
  const missionId = params?.id as string;

  const [mission, setMission] = useState<SalesMissionDetailDto | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Filter & Search
  const [searchFilter, setSearchFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('ALL');
  const [sourceFilter, setSourceFilter] = useState<string>('ALL');

  // Action states
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [discoveryFeedback, setDiscoveryFeedback] = useState<DiscoveryRunMetrics | null>(null);
  const [savingLeadId, setSavingLeadId] = useState<string | null>(null);
  // Bulk Save to CRM: selected buyer ids, progress and the last run's results
  const [selectedBuyerIds, setSelectedBuyerIds] = useState<string[]>([]);
  const [bulkProgress, setBulkProgress] = useState<{ done: number; total: number } | null>(null);
  const [bulkResults, setBulkResults] = useState<BulkItemResult[] | null>(null);
  const [expandedScoreBuyerId, setExpandedScoreBuyerId] = useState<string | null>(null);
  const [showRunHistory, setShowRunHistory] = useState(true);

  // Sub-Phase C: Outreach Governance & Conversion State
  const [activeOutreachBuyer, setActiveOutreachBuyer] = useState<SalesMissionBuyerDto | null>(null);
  const [buyerDrafts, setBuyerDrafts] = useState<any[]>([]);
  const [isLoadingDrafts, setIsLoadingDrafts] = useState(false);
  const [draftChannel, setDraftChannel] = useState<string>('EMAIL');
  const [draftLanguage, setDraftLanguage] = useState<'EN' | 'BN'>('EN');
  const [isDrafting, setIsDrafting] = useState(false);
  const [editingDraftId, setEditingDraftId] = useState<string | null>(null);
  const [editSubject, setEditSubject] = useState<string>('');
  const [editBody, setEditBody] = useState<string>('');
  const [rejectingDraftId, setRejectingDraftId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState<string>('');
  const [stageModalOpen, setStageModalOpen] = useState(false);
  const [selectedStage, setSelectedStage] = useState<string>('CONTACTED');
  const [wonDealValue, setWonDealValue] = useState<string>('');
  const [wonCurrency, setWonCurrency] = useState<string>('BDT');
  const [wonNotes, setWonNotes] = useState<string>('');
  const [lostReason, setLostReason] = useState<string>('PRICE_HIGH');
  const [testReplyText, setTestReplyText] = useState<string>('');
  const [testReplyResult, setTestReplyResult] = useState<any | null>(null);
  const [modalFeedback, setModalFeedback] = useState<string | null>(null);

  const openOutreachDrawer = async (b: SalesMissionBuyerDto) => {
    setActiveOutreachBuyer(b);
    setModalFeedback(null);
    setTestReplyResult(null);
    setEditingDraftId(null);
    setRejectingDraftId(null);
    setIsLoadingDrafts(true);
    try {
      const res = await apiClient.listOutreachDrafts(missionId, b.id);
      setBuyerDrafts(res.data || []);
    } catch {
      setBuyerDrafts([]);
    } finally {
      setIsLoadingDrafts(false);
    }
  };

  const handleGenerateDraft = async () => {
    if (!activeOutreachBuyer) return;
    setIsDrafting(true);
    setModalFeedback(null);
    try {
      const res = await apiClient.generateOutreachDraft(missionId, activeOutreachBuyer.id, {
        channel: draftChannel,
        language: draftLanguage
      });
      setBuyerDrafts([res.data, ...buyerDrafts]);
      setModalFeedback('Personalized draft generated with status DRAFT.');
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to generate draft'}`);
    } finally {
      setIsDrafting(false);
    }
  };

  const handleApproveDraft = async (draftId: string) => {
    setModalFeedback(null);
    try {
      const res = await apiClient.approveOutreachDraft(missionId, draftId);
      setBuyerDrafts(buyerDrafts.map((d) => (d.id === draftId ? res.data : d)));
      setModalFeedback('Draft marked as APPROVED. Invariant verified: Approval != Dispatch (no message sent).');
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to approve draft'}`);
    }
  };

  const handleRejectDraft = async (draftId: string) => {
    if (!rejectReason.trim()) return;
    setModalFeedback(null);
    try {
      const res = await apiClient.rejectOutreachDraft(missionId, draftId, {
        rejectionReason: rejectReason
      });
      setBuyerDrafts(buyerDrafts.map((d) => (d.id === draftId ? res.data : d)));
      setRejectingDraftId(null);
      setRejectReason('');
      setModalFeedback('Draft REJECTED with logged audit reason.');
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to reject draft'}`);
    }
  };

  const handleMarkReadyForDispatch = async (draftId: string) => {
    setModalFeedback(null);
    try {
      const res = await apiClient.markDraftReadyForDispatch(missionId, draftId);
      setBuyerDrafts(buyerDrafts.map((d) => (d.id === draftId ? res.data : d)));
      setModalFeedback('Draft state set to READY_FOR_DISPATCH.');
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to mark ready for dispatch'}`);
    }
  };

  const handleSaveDraftEdit = async (draftId: string) => {
    setModalFeedback(null);
    try {
      const res = await apiClient.editOutreachDraft(missionId, draftId, {
        subject: editSubject,
        body: editBody
      });
      setBuyerDrafts(buyerDrafts.map((d) => (d.id === draftId ? res.data : d)));
      setEditingDraftId(null);
      setModalFeedback('Draft updated and edit history logged to audit trail.');
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to edit draft'}`);
    }
  };

  const handleTestInboundReply = async () => {
    if (!activeOutreachBuyer || !testReplyText.trim()) return;
    setModalFeedback(null);
    try {
      const res = await apiClient.processBuyerReply(missionId, activeOutreachBuyer.id, {
        content: testReplyText,
        channel: 'EMAIL'
      });
      setTestReplyResult(res.data);
      if (res.data?.autoSuppressed) {
        setModalFeedback('Opt-Out detected: UNSUBSCRIBE classification created organization suppression (conversion stage preserved).');
      } else {
        setModalFeedback(`Classified as ${res.data?.classification}. Conversion stage updated.`);
      }
      loadMission();
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to process reply'}`);
    }
  };

  const handleTransitionStage = async () => {
    if (!activeOutreachBuyer) return;
    setModalFeedback(null);
    try {
      let wonEvidence: any = undefined;
      let lostReasonVal: any = undefined;

      if (selectedStage === 'WON') {
        wonEvidence = {
          dealValue: Number(wonDealValue),
          currency: wonCurrency,
          closedAt: new Date(),
          notes: wonNotes
        };
      } else if (selectedStage === 'LOST') {
        lostReasonVal = lostReason;
      }

      const res = await apiClient.transitionBuyerStage(missionId, activeOutreachBuyer.id, {
        stage: selectedStage,
        wonEvidence,
        lostReason: lostReasonVal
      });

      setActiveOutreachBuyer(res.data.buyer);
      setStageModalOpen(false);
      setModalFeedback(`Stage updated to ${selectedStage}. Commercial evidence verified.`);
      loadMission();
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to transition stage'}`);
    }
  };

  const handleManualSuppress = async () => {
    if (!activeOutreachBuyer) return;
    if (!confirm('Add this buyer to the Organization Do-Not-Contact registry?')) return;
    try {
      await apiClient.suppressBuyer(missionId, activeOutreachBuyer.id, {
        reason: 'DO_NOT_CONTACT'
      });
      setModalFeedback('Buyer added to Organization Do-Not-Contact list.');
      loadMission();
    } catch (err: any) {
      setModalFeedback(`Error: ${err?.message || 'Failed to suppress buyer'}`);
    }
  };

  const loadMission = async () => {
    if (!missionId) return;
    setIsLoading(true);
    setError(null);
    try {
      const data = await apiClient.getSalesMission(missionId);
      setMission(data);
    } catch (err: any) {
      setError(err?.message || 'Failed to load Sales Mission');
    } finally {
      setIsLoading(false);
    }
  };

  useEffect(() => {
    loadMission();
  }, [missionId]);

  const handleRefreshDiscovery = async () => {
    if (!missionId) return;
    setIsRefreshing(true);
    setError(null);
    try {
      const updated = await apiClient.refreshMission(missionId);
      setMission(updated);
      if (updated.discoveryRunMetrics) {
        setDiscoveryFeedback(updated.discoveryRunMetrics);
      }
    } catch (err: any) {
      setError(err?.message || 'Failed to refresh buyer discovery');
    } finally {
      setIsRefreshing(false);
    }
  };

  const handleSaveToCrm = async (buyer: SalesMissionBuyerDto) => {
    setSavingLeadId(buyer.id);
    try {
      // Saves the lead server-side, copies website-found emails and marks the buyer saved.
      await apiClient.saveBuyerToCrm(missionId, buyer.id);

      // Optimistically update buyer status locally
      if (mission) {
        setMission({
          ...mission,
          buyers: mission.buyers?.map((b) =>
            b.id === buyer.id ? { ...b, status: MissionBuyerStatus.SAVED_TO_CRM } : b
          ),
          buyerStats: {
            found: mission.buyerStats?.found || 0,
            savedToCrm: (mission.buyerStats?.savedToCrm || 0) + 1
          }
        });
      }
    } catch (err: any) {
      console.error('Failed to save to CRM', err);
      alert(`Could not save lead: ${err?.message || 'Unknown error'}`);
    } finally {
      setSavingLeadId(null);
    }
  };

  const handleBulkSaveToCrm = async () => {
    const ids = selectedBuyerIds.slice(0, BULK_SAVE_MAX);
    if (ids.length === 0 || bulkProgress) return;
    setBulkResults(null);
    setBulkProgress({ done: 0, total: ids.length });
    const results = await runBulk(ids, (id) => apiClient.saveBuyerToCrm(missionId, id), {
      onProgress: (done, total) => setBulkProgress({ done, total })
    });
    const savedIds = new Set(results.filter((r) => r.ok).map((r) => r.id));
    setMission((prev) =>
      prev
        ? {
            ...prev,
            buyers: prev.buyers?.map((b) => (savedIds.has(b.id) ? { ...b, status: MissionBuyerStatus.SAVED_TO_CRM } : b)),
            buyerStats: {
              found: prev.buyerStats?.found || 0,
              savedToCrm: (prev.buyerStats?.savedToCrm || 0) + savedIds.size
            }
          }
        : prev
    );
    setSelectedBuyerIds((prev) => prev.filter((id) => !savedIds.has(id)));
    setBulkResults(results);
    setBulkProgress(null);
  };

  const toggleBuyerSelected = (buyerId: string, checked: boolean) => {
    setSelectedBuyerIds((prev) =>
      checked ? (prev.includes(buyerId) ? prev : [...prev, buyerId]) : prev.filter((id) => id !== buyerId)
    );
  };

  const handleExportCsv = () => {
    if (!mission?.buyers || mission.buyers.length === 0) return;

    // Opted-out / suppressed buyers never leave the system in an export.
    const exportable = mission.buyers.filter((b) => !b.isSuppressed);
    const headers = ['Business Name', 'Category', 'Address', 'City', 'Phone', 'Website', 'Matched Category', 'Provider', 'Status'];
    const rows = exportable.map((b) => [
      b.businessName,
      b.category,
      b.address,
      b.city,
      b.phone,
      b.website,
      b.matchedBuyerCategory,
      b.provider,
      b.status
    ]);

    downloadCsv(`mission-${mission.id}-buyers.csv`, buildCsv(headers, rows));
  };

  const buyers = mission?.buyers || [];
  const filteredBuyers = buyers.filter((b) => {
    const matchesSearch =
      !searchFilter.trim() ||
      b.businessName.toLowerCase().includes(searchFilter.toLowerCase()) ||
      (b.category && b.category.toLowerCase().includes(searchFilter.toLowerCase())) ||
      (b.matchedBuyerCategory && b.matchedBuyerCategory.toLowerCase().includes(searchFilter.toLowerCase()));

    const matchesStatus =
      statusFilter === 'ALL' ||
      (statusFilter === 'SAVED_TO_CRM' && b.status === MissionBuyerStatus.SAVED_TO_CRM) ||
      (statusFilter === 'POTENTIAL' && b.status === MissionBuyerStatus.POTENTIAL) ||
      (statusFilter === 'DISQUALIFIED' && b.status === MissionBuyerStatus.DISQUALIFIED);

    const matchesSource =
      sourceFilter === 'ALL' ||
      (sourceFilter === 'DISCOVERY' && !['facebook-lead-ads', 'tiktok-lead-gen'].includes(b.provider)) ||
      (sourceFilter === 'FACEBOOK' && b.provider.startsWith('facebook')) ||
      (sourceFilter === 'TIKTOK' && b.provider.startsWith('tiktok')) ||
      (sourceFilter === 'INBOUND' && ['facebook-lead-ads', 'tiktok-lead-gen'].includes(b.provider));

    return matchesSearch && matchesStatus && matchesSource;
  });
  const selectableShown = filteredBuyers.filter((b) => isBulkSelectable(b, MissionBuyerStatus.SAVED_TO_CRM));
  const allShownSelected =
    selectableShown.length > 0 && selectableShown.every((b) => selectedBuyerIds.includes(b.id));
  const buyerNameById = new Map(buyers.map((b) => [b.id, b.businessName]));

  return (
    <AppShell>
      <div className="p-6 max-w-7xl mx-auto space-y-6">
        {/* Navigation & Header */}
        <div className="flex items-center justify-between">
          <Link
            href="/sales-missions"
            className="inline-flex items-center gap-1.5 text-xs text-slate-400 hover:text-slate-200 transition"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            <span>All Sales Missions</span>
          </Link>

          <div className="flex items-center gap-2">
            <button
              onClick={handleExportCsv}
              disabled={buyers.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-300 text-xs font-medium transition disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Export CSV</span>
            </button>

            <button
              id="rerun-discovery-btn"
              onClick={handleRefreshDiscovery}
              disabled={isRefreshing}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-medium transition disabled:opacity-50"
              title="Search next untried target categories and sub-areas, returning new buyers only"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${isRefreshing ? 'animate-spin' : ''}`} />
              <span>{isRefreshing ? 'Searching next combinations...' : 'Find More Buyers'}</span>
            </button>
          </div>
        </div>

        {error && (
          <div className="p-4 bg-rose-500/10 border border-rose-500/20 rounded-xl text-rose-300 text-sm flex items-center gap-3">
            <AlertCircle className="w-5 h-5 flex-shrink-0" />
            <span>{error}</span>
          </div>
        )}

        {discoveryFeedback && (
          <div
            id="discovery-feedback-banner"
            className={`p-4 rounded-xl border text-sm flex items-start justify-between gap-3 ${
              discoveryFeedback.newBuyersAdded > 0
                ? 'bg-emerald-500/10 border-emerald-500/20 text-emerald-300'
                : 'bg-amber-500/10 border-amber-500/20 text-amber-300'
            }`}
          >
            <div className="flex items-start gap-2.5">
              {discoveryFeedback.newBuyersAdded > 0 ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-400 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertCircle className="w-5 h-5 text-amber-400 flex-shrink-0 mt-0.5" />
              )}
              <div className="space-y-1.5">
                <div className="font-semibold text-sm">
                  {discoveryFeedback.newBuyersAdded > 0
                    ? `${discoveryFeedback.newBuyersAdded} new potential buyers found`
                    : 'No new buyers were found for the executed search combinations.'}
                </div>
                <div className="text-xs opacity-90 space-y-1">
                  <div>
                    {discoveryFeedback.newBuyersAdded > 0
                      ? `${discoveryFeedback.newBuyersAdded} new buyers added · ${discoveryFeedback.duplicatesSkipped ?? (discoveryFeedback.previouslyDiscoveredSkipped + discoveryFeedback.providerDuplicatesSkipped)} duplicates skipped · Mission total: ${discoveryFeedback.missionTotal ?? mission?.buyers?.length ?? 0} unique buyers`
                      : `${discoveryFeedback.duplicatesSkipped ?? (discoveryFeedback.previouslyDiscoveredSkipped + discoveryFeedback.providerDuplicatesSkipped)} duplicates were skipped.`}
                  </div>

                  {/* Summary Metric Badges */}
                  <div className="flex flex-wrap gap-2 pt-1 text-[11px]">
                    <span className="px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700/60 text-slate-300">
                      Merged Duplicates: <strong className="text-slate-100">{discoveryFeedback.mergedDuplicates ?? (discoveryFeedback.duplicatesSkipped ?? 0)}</strong>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700/60 text-slate-300">
                      Contactable: <strong className="text-emerald-400">{discoveryFeedback.contactableCount ?? 0}</strong>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700/60 text-slate-300">
                      HOT Buyers: <strong className="text-rose-400">{discoveryFeedback.hotBuyersCount ?? 0}</strong>
                    </span>
                    <span className="px-2 py-0.5 rounded bg-slate-900/80 border border-slate-700/60 text-slate-300">
                      High-Intent Buyers: <strong className="text-purple-400">{discoveryFeedback.highIntentCount ?? 0}</strong>
                    </span>
                  </div>

                  {/* Multi-Source Provider Breakdown */}
                  {discoveryFeedback.providerBreakdown && Object.keys(discoveryFeedback.providerBreakdown).length > 0 && (
                    <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[11px]">
                      <span className="text-slate-400 font-medium">Source Breakdown:</span>
                      {Object.entries(discoveryFeedback.providerBreakdown).map(([prov, count]) => {
                        const labels: Record<string, string> = {
                          'osm': 'OpenStreetMap',
                          'google-places': 'Google Places',
                          'facebook-business': 'Facebook Business',
                          'facebook-lead-ads': 'Facebook Lead Ads',
                          'tiktok-business': 'TikTok Business',
                          'tiktok-lead-gen': 'TikTok Lead Gen',
                          'public-directory': 'Public Directory',
                          'public-rfq': 'Public RFQ'
                        };
                        return (
                          <span
                            key={prov}
                            className="px-2 py-0.5 rounded bg-indigo-950/50 border border-indigo-500/30 text-indigo-200 font-mono text-[10px]"
                          >
                            {labels[prov] || prov}: <strong>{count}</strong>
                          </span>
                        );
                      })}
                    </div>
                  )}

                  {discoveryFeedback.targetsUsed && discoveryFeedback.targetsUsed.length > 0 && (
                    <div className="text-[11px] opacity-80 pt-0.5">
                      Targets: {discoveryFeedback.targetsUsed.join(', ')} | Locations: {discoveryFeedback.locationsUsed?.join(', ') || 'Base Market'}
                    </div>
                  )}
                </div>
              </div>
            </div>
            <button
              onClick={() => setDiscoveryFeedback(null)}
              className="text-xs opacity-60 hover:opacity-100 flex-shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-24 text-slate-400 space-y-3">
            <Loader2 className="w-8 h-8 animate-spin text-indigo-400" />
            <span className="text-sm">Loading mission command center...</span>
          </div>
        ) : !mission ? (
          <div className="p-12 text-center text-slate-400">Mission not found</div>
        ) : (
          <div className="space-y-6">
            {/* Top Mission Header Card */}
            <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-6 space-y-4">
              <div className="flex flex-col md:flex-row md:items-center md:justify-between gap-4">
                <div className="space-y-1">
                  <div className="flex items-center gap-3">
                    <span className="px-2.5 py-1 rounded-full text-xs font-semibold bg-emerald-500/10 text-emerald-400 border border-emerald-500/20">
                      {mission.status}
                    </span>
                    <span className="text-xs text-slate-400 font-medium">
                      Target: {mission.targetMarket}
                    </span>
                  </div>
                  <h1 className="text-2xl font-bold text-slate-100 tracking-tight">
                    {mission.name}
                  </h1>
                </div>

                <div className="flex items-center gap-4 text-xs">
                  <div className="text-right">
                    <div className="text-slate-400">Sales Goal</div>
                    <div className="font-semibold text-slate-200">
                      {SALES_MISSION_GOAL_LABELS[mission.goal as SalesMissionGoal] || mission.goal}
                    </div>
                  </div>
                  <div className="text-right pl-4 border-l border-slate-800">
                    <div className="text-slate-400">Buyers Found</div>
                    <div className="font-semibold text-indigo-400 text-sm">
                      {buyers.length}
                    </div>
                  </div>
                  <div className="text-right pl-4 border-l border-slate-800">
                    <div className="text-slate-400">Saved to CRM</div>
                    <div className="font-semibold text-emerald-400 text-sm">
                      {mission.buyerStats?.savedToCrm || 0}
                    </div>
                  </div>
                </div>
              </div>

              {/* Linked Product Banner */}
              {mission.product && (
                <div className="p-3 bg-slate-900/60 border border-slate-800/60 rounded-xl flex items-center justify-between text-xs">
                  <div className="flex items-center gap-2">
                    <Package className="w-4 h-4 text-indigo-400 flex-shrink-0" />
                    <span className="font-medium text-slate-200">Linked Product:</span>
                    <span className="text-slate-300 font-semibold">{mission.product.name}</span>
                    <span className="text-slate-400">({mission.product.stockQuantity} in stock)</span>
                  </div>
                  <Link
                    href={`/products`}
                    className="text-indigo-400 hover:text-indigo-300 font-medium flex items-center gap-1"
                  >
                    <span>View Product</span>
                    <ExternalLink className="w-3 h-3" />
                  </Link>
                </div>
              )}
            </div>

            {/* AI Product Analysis Snapshot (Reopened without re-calling external APIs) */}
            {mission.productAnalysisSnapshot && (
              <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-6 space-y-4">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-400" />
                    <h3 className="text-sm font-semibold text-slate-200">
                      AI Product Analysis Snapshot
                    </h3>
                  </div>
                  <span className="text-[11px] text-slate-500 font-mono">
                    Persisted Snapshot (Zero API cost)
                  </span>
                </div>

                <div className="p-3.5 bg-indigo-950/20 border border-indigo-500/20 rounded-xl space-y-1.5">
                  <div className="flex items-center gap-2 text-xs">
                    <span className="text-slate-400">Classified Category:</span>
                    <span className="font-semibold text-indigo-300">
                      {mission.productAnalysisSnapshot.productCategory}
                    </span>
                  </div>
                  <p className="text-xs text-slate-300 leading-relaxed">
                    {mission.productAnalysisSnapshot.productSummary}
                  </p>
                </div>

                <div className="space-y-2">
                  <div className="text-xs font-semibold text-slate-300">Target Buyer Categories:</div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-2.5">
                    {mission.productAnalysisSnapshot.buyerTargets.map((b, i) => (
                      <div
                        key={i}
                        className="p-3 rounded-lg bg-slate-900 border border-slate-800 text-xs space-y-1"
                      >
                        <div className="flex items-center justify-between">
                          <span className="font-semibold text-slate-200">{b.category}</span>
                          <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-indigo-500/10 text-indigo-300">
                            {b.confidence}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-400 line-clamp-2">{b.reason}</p>
                      </div>
                    ))}
                  </div>
                </div>

                {/* Sub-Phase B: Ideal Buyer Profile (Strict schema) */}
                {mission.productAnalysisSnapshot.idealBuyerProfile && (
                  <div className="p-4 rounded-xl bg-slate-900/80 border border-slate-800 space-y-3">
                    <div className="flex items-center justify-between">
                      <span className="text-xs font-semibold text-slate-200">Ideal Buyer Profile (Targeting Blueprint)</span>
                      <span className="text-[10px] text-indigo-400 font-mono">Gemini Strategic ICP</span>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-2 md:grid-cols-3 gap-3 text-xs">
                      <div>
                        <div className="text-[11px] text-slate-400 mb-1">Primary Buyer Types:</div>
                        <div className="flex flex-wrap gap-1">
                          {mission.productAnalysisSnapshot.idealBuyerProfile.primaryBuyerTypes.map((t, idx) => (
                            <span key={idx} className="px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 text-[10px] font-medium">
                              {t}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400 mb-1">Secondary Buyer Types:</div>
                        <div className="flex flex-wrap gap-1">
                          {mission.productAnalysisSnapshot.idealBuyerProfile.secondaryBuyerTypes.map((t, idx) => (
                            <span key={idx} className="px-2 py-0.5 rounded bg-slate-800 text-slate-300 text-[10px]">
                              {t}
                            </span>
                          ))}
                        </div>
                      </div>
                      <div>
                        <div className="text-[11px] text-slate-400 mb-1">Recommended Pitch Angles:</div>
                        <ul className="list-disc list-inside text-[11px] text-slate-300 space-y-0.5">
                          {mission.productAnalysisSnapshot.idealBuyerProfile.recommendedPitchAngles.slice(0, 2).map((a, idx) => (
                            <li key={idx} className="truncate">{a}</li>
                          ))}
                        </ul>
                      </div>
                    </div>
                  </div>
                )}

                {/* Sub-Phase B: Product-Level AI Suggested Related Needs */}
                {mission.productAnalysisSnapshot.suggestedRelatedNeeds && mission.productAnalysisSnapshot.suggestedRelatedNeeds.length > 0 && (
                  <div className="p-3 rounded-xl bg-indigo-950/20 border border-indigo-500/20 space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-indigo-300">AI Suggested Related Needs</span>
                      <span className="text-[10px] text-slate-400 italic">Prediction only — not verified commercial demand.</span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {mission.productAnalysisSnapshot.suggestedRelatedNeeds.map((need, ni) => (
                        <span key={ni} className="px-2.5 py-0.5 rounded-full bg-indigo-500/10 text-indigo-300 border border-indigo-500/20 text-[11px]">
                          {need}
                        </span>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Discovery Run History Section */}
            {(() => {
              const runs = (mission.discoveryRuns || (mission.productAnalysisSnapshot as any)?.discoveryRuns || []) as DiscoveryRunMetrics[];
              if (runs.length === 0) return null;

              return (
                <div className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-5 space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <History className="w-4 h-4 text-indigo-400" />
                      <h3 className="text-sm font-semibold text-slate-200">
                        Discovery Run History ({runs.length} {runs.length === 1 ? 'Run' : 'Runs'})
                      </h3>
                    </div>
                    <button
                      type="button"
                      onClick={() => setShowRunHistory(!showRunHistory)}
                      className="text-xs text-slate-400 hover:text-slate-200 flex items-center gap-1 transition"
                    >
                      <span>{showRunHistory ? 'Collapse' : 'Expand'}</span>
                      {showRunHistory ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                    </button>
                  </div>

                  {showRunHistory && (
                    <div className="space-y-2 pt-1">
                      {runs.map((r, i) => (
                        <div
                          key={i}
                          className="p-3 bg-slate-900/80 border border-slate-800/90 rounded-xl text-xs space-y-1.5"
                        >
                          <div className="flex items-center justify-between">
                            <span className="font-semibold text-slate-200">
                              Run #{r.runNumber || i + 1}
                            </span>
                            <span className="text-emerald-400 font-semibold">
                              +{r.newBuyersAdded} new buyers
                            </span>
                          </div>
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-[11px] text-slate-400">
                            <div>
                              <span className="text-slate-500">Targets:</span>{' '}
                              <span className="text-slate-300">{r.targetsUsed?.join(', ') || 'General'}</span>
                            </div>
                            <div>
                              <span className="text-slate-500">Locations:</span>{' '}
                              <span className="text-slate-300">{r.locationsUsed?.join(', ') || mission.targetMarket}</span>
                            </div>
                            <div>
                              <span className="text-slate-500">Duplicates Skipped:</span>{' '}
                              <span className="text-slate-300">
                                {r.duplicatesSkipped ?? (r.previouslyDiscoveredSkipped + r.providerDuplicatesSkipped)}
                              </span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })()}

            {/* Discovered Businesses / Buyers Section */}
            <div className="space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Building2 className="w-5 h-5 text-indigo-400" />
                  <h2 className="text-lg font-bold text-slate-100">Discovered Businesses</h2>
                  <span className="text-xs px-2 py-0.5 rounded-full bg-slate-800 text-slate-300 font-medium">
                    {filteredBuyers.length} of {buyers.length}
                  </span>
                </div>

                {/* Filters */}
                <div className="flex items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                    <input
                      type="text"
                      value={searchFilter}
                      onChange={(e) => setSearchFilter(e.target.value)}
                      placeholder="Filter businesses..."
                      className="pl-8 pr-3 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-200 placeholder:text-slate-500 focus:outline-none focus:border-indigo-500"
                    />
                  </div>

                  <select
                    value={statusFilter}
                    onChange={(e) => setStatusFilter(e.target.value)}
                    className="px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-300 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="ALL">All Status</option>
                    <option value="POTENTIAL">Potential</option>
                    <option value="SAVED_TO_CRM">Saved to CRM</option>
                    <option value="DISQUALIFIED">Disqualified</option>
                  </select>

                  <select
                    value={sourceFilter}
                    onChange={(e) => setSourceFilter(e.target.value)}
                    className="px-2.5 py-1.5 bg-slate-900 border border-slate-800 rounded-lg text-xs text-slate-300 focus:outline-none focus:border-indigo-500"
                  >
                    <option value="ALL">All Sources</option>
                    <option value="DISCOVERY">Discovery Results</option>
                    <option value="INBOUND">All Inbound Leads</option>
                    <option value="FACEBOOK">Facebook Leads</option>
                    <option value="TIKTOK">TikTok Leads</option>
                  </select>
                </div>
              </div>

              {/* Bulk Save to CRM (creates or merges leads only; nothing is sent) */}
              {selectableShown.length > 0 && (
                <div id="bulk-save-bar" className="flex flex-wrap items-center gap-3 px-4 py-2.5 rounded-xl bg-slate-950/60 border border-slate-800 text-xs">
                  <label className="flex items-center gap-2 text-slate-300 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={allShownSelected}
                      disabled={Boolean(bulkProgress)}
                      onChange={(e) =>
                        setSelectedBuyerIds(
                          e.target.checked
                            ? Array.from(new Set([...selectedBuyerIds, ...selectableShown.map((b) => b.id)]))
                            : selectedBuyerIds.filter((id) => !selectableShown.some((b) => b.id === id))
                        )
                      }
                    />
                    <span>Select all shown ({selectableShown.length})</span>
                  </label>
                  <button
                    type="button"
                    onClick={handleBulkSaveToCrm}
                    disabled={selectedBuyerIds.length === 0 || Boolean(bulkProgress)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white font-semibold disabled:opacity-50"
                  >
                    {bulkProgress ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <BookmarkPlus className="w-3.5 h-3.5" />}
                    {bulkProgress
                      ? `Saving ${bulkProgress.done} of ${bulkProgress.total}...`
                      : `Save selected to CRM (${Math.min(selectedBuyerIds.length, BULK_SAVE_MAX)})`}
                  </button>
                  {selectedBuyerIds.length > BULK_SAVE_MAX && (
                    <span className="text-amber-300">Up to {BULK_SAVE_MAX} per run; the rest stay selected.</span>
                  )}
                  <span className="text-slate-500">Buyers marked Do Not Contact cannot be selected.</span>
                </div>
              )}

              {bulkResults && (
                <div role="status" className="px-4 py-3 rounded-xl bg-slate-950/60 border border-slate-800 text-xs space-y-1.5">
                  <p className="text-slate-200">
                    Saved {bulkResults.filter((r) => r.ok).length} of {bulkResults.length} to CRM.{' '}
                    <Link href="/leads" className="text-indigo-400 hover:text-indigo-300 underline">
                      Open Contacts
                    </Link>
                  </p>
                  {bulkResults
                    .filter((r) => !r.ok)
                    .map((r) => (
                      <p key={r.id} className="text-rose-300">
                        {buyerNameById.get(r.id) ?? r.id}: {r.error}
                      </p>
                    ))}
                </div>
              )}

              {filteredBuyers.length === 0 ? (
                <div className="p-12 text-center bg-slate-950/40 border border-slate-800 rounded-2xl space-y-2">
                  <Building2 className="w-8 h-8 text-slate-500 mx-auto" />
                  <p className="text-sm text-slate-300">No businesses match current filters</p>
                  <p className="text-xs text-slate-500">
                    Try broadening your search or click "Find More Buyers" to query next combinations.
                  </p>
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                  {filteredBuyers.map((buyer) => {
                    const isSaved = buyer.status === MissionBuyerStatus.SAVED_TO_CRM;
                    const isSaving = savingLeadId === buyer.id;
                    const canSelect = isBulkSelectable(buyer, MissionBuyerStatus.SAVED_TO_CRM);

                    return (
                      <div
                        key={buyer.id}
                        className="bg-slate-950/60 border border-slate-800/80 rounded-2xl p-5 hover:border-slate-700 transition flex flex-col justify-between space-y-3"
                      >
                        <div className="space-y-2">
                          <div className="flex items-start justify-between gap-2">
                            <div>
                              <div className="flex items-center gap-2">
                                {canSelect && (
                                  <input
                                    type="checkbox"
                                    aria-label={`Select ${buyer.businessName}`}
                                    checked={selectedBuyerIds.includes(buyer.id)}
                                    disabled={Boolean(bulkProgress)}
                                    onChange={(e) => toggleBuyerSelected(buyer.id, e.target.checked)}
                                  />
                                )}
                                <h3 className="font-semibold text-slate-100 text-base">
                                  {buyer.businessName}
                                </h3>
                                {buyer.isNew && (
                                  <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-indigo-500/20 text-indigo-300 border border-indigo-500/30 uppercase tracking-wide">
                                    NEW
                                  </span>
                                )}
                              </div>
                              {buyer.category && (
                                <span className="text-xs text-slate-400">{buyer.category}</span>
                              )}
                            </div>

                            <div className="flex flex-col items-end gap-1 flex-shrink-0">
                              {buyer.isSuppressed && (
                                <span
                                  className="inline-flex items-center gap-1 text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-rose-500/20 text-rose-300 border border-rose-500/40"
                                  title="Hard-blocked from outreach. Do-Not-Contact registry enforced."
                                >
                                  <ShieldAlert className="w-3 h-3 text-rose-400" />
                                  DO NOT CONTACT
                                </span>
                              )}
                              {buyer.conversionStage && (
                                <span className="text-[10px] font-bold px-2 py-0.5 rounded uppercase bg-indigo-950/60 text-indigo-300 border border-indigo-500/30">
                                  Stage: {buyer.conversionStage}
                                </span>
                              )}
                              <span
                                className={`text-[10px] font-bold px-2 py-0.5 rounded uppercase ${
                                  isSaved
                                    ? 'bg-emerald-500/10 text-emerald-400 border border-emerald-500/20'
                                    : 'bg-slate-800 text-slate-300'
                                }`}
                              >
                                {isSaved ? 'In CRM' : buyer.status}
                              </span>
                            </div>
                          </div>

                          {/* Buyer Score (0-100) Badge, Priority Badge & Expandable Breakdown */}
                          <div className="flex flex-wrap items-center gap-2 pt-0.5">
                            {buyer.priority && (
                              <span
                                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold border ${
                                  buyer.priority === 'HOT'
                                    ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                    : buyer.priority === 'WARM'
                                    ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                    : 'bg-slate-800 text-slate-400 border-slate-700'
                                }`}
                                title={
                                  buyer.priority === 'HOT'
                                    ? 'HOT PRIORITY: High commercial qualification match based on intent and fit. Not a guaranteed buyer.'
                                    : `Priority: ${buyer.priority}`
                                }
                              >
                                {buyer.priority === 'HOT' && <Flame className="w-3.5 h-3.5 text-rose-400" />}
                                <span>{buyer.priority}</span>
                              </span>
                            )}

                            {buyer.wholesaleIntent && buyer.wholesaleIntent !== 'NONE' && (
                              <span
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-[11px] font-bold bg-purple-500/10 text-purple-300 border border-purple-500/30"
                                title={`Evidence-backed intent signals: ${buyer.wholesaleIntentSignals?.join(', ') || 'verified'}`}
                              >
                                <span>Intent: {buyer.wholesaleIntent}</span>
                              </span>
                            )}

                            {buyer.buyerScore !== null && buyer.buyerScore !== undefined && (
                              <button
                                type="button"
                                onClick={() => setExpandedScoreBuyerId(expandedScoreBuyerId === buyer.id ? null : buyer.id)}
                                className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-bold border transition ${
                                  buyer.buyerScore >= 85
                                    ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30 hover:bg-emerald-500/20'
                                    : buyer.buyerScore >= 70
                                    ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30 hover:bg-indigo-500/20'
                                    : 'bg-amber-500/10 text-amber-300 border-amber-500/30 hover:bg-amber-500/20'
                                }`}
                                title="Click to view score breakdown"
                              >
                                <Award className="w-3.5 h-3.5" />
                                <span>Buyer Score: {buyer.buyerScore}</span>
                                <span className="text-[10px] font-normal opacity-70">/100</span>
                                {expandedScoreBuyerId === buyer.id ? (
                                  <ChevronUp className="w-3 h-3 ml-0.5" />
                                ) : (
                                  <ChevronDown className="w-3 h-3 ml-0.5" />
                                )}
                              </button>
                            )}

                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-mono border ${
                                buyer.provider === 'facebook-lead-ads' || buyer.provider === 'tiktok-lead-gen'
                                  ? 'bg-cyan-500/10 text-cyan-300 border-cyan-500/30'
                                  : 'bg-slate-900 text-slate-400 border-slate-800'
                              }`}
                            >
                              <span>Src: {buyer.provider}</span>
                              {(buyer.provider === 'facebook-lead-ads' || buyer.provider === 'tiktok-lead-gen') && (
                                <span className="font-semibold text-cyan-400">· INBOUND</span>
                              )}
                            </span>

                            {(buyer.provider === 'facebook-lead-ads' || buyer.provider === 'tiktok-lead-gen') && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-amber-500/10 text-amber-300 border border-amber-500/20">
                                Review: Inbound (Uncontacted)
                              </span>
                            )}
                          </div>

                          {expandedScoreBuyerId === buyer.id && buyer.scoreBreakdown && (
                            <div className="mt-2 p-3 bg-slate-900 border border-slate-800 rounded-xl space-y-1.5 text-[11px] animate-in fade-in duration-150">
                              <div className="flex items-center justify-between font-semibold text-slate-300 border-b border-slate-800 pb-1">
                                <span>Score Component (V2)</span>
                                <span>Rating</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Product Fit (20%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.productFit}%</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Category Match (20%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.categoryMatch}%</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Location Fit (15%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.locationFit}%</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Contactability (20%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.contactability}%</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Source Confidence (10%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.sourceConfidence}%</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-400">
                                <span>Intent Strength (15%)</span>
                                <span className="font-mono text-slate-200">{buyer.scoreBreakdown.intentStrength ?? 0}%</span>
                              </div>
                              <div className="pt-1 text-[10px] text-slate-500 italic">
                                Advisory AI evaluation · Facts verified via public records
                              </div>
                            </div>
                          )}

                          {/* Address / Location */}
                          {(buyer.address || buyer.city) && (
                            <div className="flex items-center gap-1.5 text-xs text-slate-400">
                              <MapPin className="w-3.5 h-3.5 text-slate-500 flex-shrink-0" />
                              <span className="truncate">
                                {[buyer.address, buyer.city].filter(Boolean).join(', ')}
                              </span>
                            </div>
                          )}

                          {/* Provenance Tags & Multi-Source Badges (Section 18) */}
                          {(() => {
                            const formatSourceName = (nameOrType: string) => {
                              const map: Record<string, string> = {
                                'facebook-business': 'Facebook Business',
                                'FACEBOOK_BUSINESS': 'Facebook Business',
                                'facebook-lead-ads': 'Facebook Lead Ads',
                                'FACEBOOK_LEAD_ADS': 'Facebook Lead Ads',
                                'tiktok-business': 'TikTok Business',
                                'TIKTOK_BUSINESS': 'TikTok Business',
                                'tiktok-lead-gen': 'TikTok Lead Gen',
                                'TIKTOK_LEAD_GEN': 'TikTok Lead Gen',
                                'google-places': 'Google Places',
                                'GOOGLE_PLACES': 'Google Places',
                                'osm': 'OSM',
                                'OPENSTREETMAP': 'OSM',
                                'public-rfq': 'Public RFQ',
                                'PUBLIC_RFQ': 'Public RFQ',
                                'company-website': 'Company Website',
                                'COMPANY_WEBSITE': 'Company Website',
                                'public-directory': 'Public Directory',
                                'PUBLIC_DIRECTORY': 'Public Directory'
                              };
                              return map[nameOrType] || nameOrType;
                            };

                            const primaryLabel = formatSourceName(buyer.provider);
                            const otherSources = Array.isArray(buyer.sourceEvidences)
                              ? Array.from(new Set(
                                  buyer.sourceEvidences
                                    .map((se: any) => formatSourceName(se.sourceType || se.sourceName || ''))
                                    .filter((s: string) => s && s.toLowerCase() !== primaryLabel.toLowerCase())
                                ))
                              : [];

                            return (
                              <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                {buyer.matchedBuyerCategory && (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-medium bg-indigo-500/10 text-indigo-300 border border-indigo-500/20">
                                    Target: {buyer.matchedBuyerCategory}
                                  </span>
                                )}

                                {/* Primary Source Chip */}
                                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-slate-900 border border-slate-700 text-slate-200">
                                  <span className="text-slate-400">Primary:</span>
                                  <strong>{primaryLabel}</strong>
                                </span>

                                {/* Also found via secondary sources */}
                                {otherSources.length > 0 && (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded text-[10px] font-medium bg-indigo-950/40 border border-indigo-500/30 text-indigo-300">
                                    <span className="text-indigo-400/80">Also via:</span>
                                    <span>{otherSources.join(', ')}</span>
                                  </span>
                                )}

                                {buyer.sourceConfidence && (
                                  <span
                                    className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                      buyer.sourceConfidence === 'VERY_HIGH'
                                        ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                        : buyer.sourceConfidence === 'HIGH'
                                        ? 'bg-indigo-500/10 text-indigo-300 border-indigo-500/30'
                                        : 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                    }`}
                                  >
                                    Confidence: {buyer.sourceConfidence}
                                  </span>
                                )}

                                {buyer.sourceEvidences && buyer.sourceEvidences.length > 1 && (
                                  <span className="px-2 py-0.5 rounded text-[10px] font-semibold bg-emerald-950/40 text-emerald-400 border border-emerald-600/30">
                                    {buyer.sourceEvidences.length} Verified Sources
                                  </span>
                                )}
                              </div>
                            );
                          })()}

                          {/* Sub-Phase B: AI Suggested Related Needs for this Buyer */}
                          {buyer.suggestedRelatedNeeds && buyer.suggestedRelatedNeeds.length > 0 && (
                            <div className="pt-2 border-t border-slate-800/60 space-y-1">
                              <div className="flex items-center justify-between text-[11px]">
                                <span className="font-semibold text-slate-300">AI Suggested Related Needs</span>
                                <span className="text-[10px] text-slate-500 italic">Prediction only — not verified commercial demand.</span>
                              </div>
                              <div className="flex flex-wrap gap-1">
                                {buyer.suggestedRelatedNeeds.map((need, ni) => (
                                  <span key={ni} className="px-2 py-0.5 rounded bg-slate-900 border border-slate-800 text-slate-300 text-[10px]">
                                    {need}
                                  </span>
                                ))}
                              </div>
                            </div>
                          )}
                        </div>

                        {/* Contacts & Actions */}
                        <div className="pt-3 border-t border-slate-800/60 space-y-3">
                          <div className="flex flex-wrap items-center gap-3 text-xs">
                            {buyer.phone ? (
                              <div className="flex items-center gap-1 text-slate-300 font-mono">
                                <Phone className="w-3.5 h-3.5 text-emerald-400" />
                                <span>{buyer.phone}</span>
                              </div>
                            ) : (
                              <span className="text-slate-500 text-[11px]">No phone listed</span>
                            )}

                            {/* Enriched Email if available */}
                            {(() => {
                              const email = buyer.enrichedContacts?.find((c) => c.type === 'EMAIL')?.value;
                              if (!email) return null;
                              return (
                                <a
                                  href={`mailto:${email}`}
                                  className="flex items-center gap-1 text-slate-300 hover:text-slate-100"
                                >
                                  <Mail className="w-3.5 h-3.5 text-indigo-400" />
                                  <span>{email}</span>
                                </a>
                              );
                            })()}

                            {buyer.website ? (
                              <a
                                href={buyer.website}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="flex items-center gap-1 text-indigo-400 hover:text-indigo-300"
                              >
                                <Globe className="w-3.5 h-3.5" />
                                <span>Website</span>
                                <ExternalLink className="w-2.5 h-2.5" />
                              </a>
                            ) : null}

                            {/* PHONE != WHATSAPP Invariant Display */}
                            {buyer.whatsappStatus === 'EXPLICIT_VERIFIED' ? (
                              <span
                                className="text-[10px] px-2 py-0.5 rounded bg-emerald-500/10 text-emerald-400 border border-emerald-500/30 font-semibold"
                                title="Explicit WhatsApp link verified on official company listing"
                              >
                                WhatsApp: Verified (wa.me)
                              </span>
                            ) : (
                              <span
                                className="text-[10px] px-2 py-0.5 rounded bg-slate-900 text-slate-500 border border-slate-800"
                                title="Phone numbers are not assumed to have WhatsApp without explicit evidence"
                              >
                                WhatsApp: Unverified
                              </span>
                            )}
                          </div>

                          {/* CTA */}
                          <div className="flex items-center justify-end gap-2">
                            <button
                              type="button"
                              onClick={() => openOutreachDrawer(buyer)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 text-xs font-semibold border border-slate-700 transition"
                            >
                              <Send className="w-3.5 h-3.5 text-indigo-400" />
                              <span>Outreach & Stage</span>
                            </button>

                            {isSaved ? (
                              <span className="inline-flex items-center gap-1.5 text-xs text-emerald-400 font-medium py-1 px-2 rounded bg-emerald-500/10 border border-emerald-500/20">
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Saved to CRM</span>
                              </span>
                            ) : (
                              <button
                                type="button"
                                disabled={isSaving}
                                onClick={() => handleSaveToCrm(buyer)}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 text-white text-xs font-semibold transition disabled:opacity-50"
                              >
                                {isSaving ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <BookmarkPlus className="w-3.5 h-3.5" />
                                )}
                                <span>Save to CRM</span>
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        )}

        {/* Outreach, Governance, Classification & Conversion Modal */}
        {activeOutreachBuyer && (
          <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4 overflow-y-auto">
            <div className="bg-slate-900 border border-slate-800 rounded-2xl max-w-4xl w-full max-h-[92vh] flex flex-col overflow-hidden shadow-2xl">
              {/* Modal Header */}
              <div className="p-5 border-b border-slate-800 flex items-start justify-between gap-4 bg-slate-950/50">
                <div className="space-y-1">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h3 className="text-lg font-bold text-slate-100">{activeOutreachBuyer.businessName}</h3>
                    {activeOutreachBuyer.isSuppressed && (
                      <span className="inline-flex items-center gap-1 text-[11px] font-bold px-2 py-0.5 rounded bg-rose-500/20 text-rose-300 border border-rose-500/40">
                        <ShieldAlert className="w-3.5 h-3.5 text-rose-400" />
                        DO NOT CONTACT
                      </span>
                    )}
                    <span className="text-xs px-2 py-0.5 rounded bg-indigo-500/10 text-indigo-300 border border-indigo-500/30 font-semibold">
                      Stage: {activeOutreachBuyer.conversionStage || 'DISCOVERED'}
                    </span>
                    {activeOutreachBuyer.priority && (
                      <span className="text-xs px-2 py-0.5 rounded bg-slate-800 text-slate-300 border border-slate-700 font-semibold">
                        {activeOutreachBuyer.priority}
                      </span>
                    )}
                  </div>
                  <p className="text-xs text-slate-400">
                    {activeOutreachBuyer.category || 'Buyer'} · {activeOutreachBuyer.address || activeOutreachBuyer.city || 'Location unverified'}
                  </p>
                </div>

                <button
                  type="button"
                  onClick={() => setActiveOutreachBuyer(null)}
                  className="p-1.5 text-slate-400 hover:text-slate-100 hover:bg-slate-800 rounded-lg transition"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              {/* Invariant Banner */}
              <div className="bg-indigo-950/30 border-b border-indigo-500/20 px-5 py-2.5 flex items-center gap-2 text-xs text-indigo-300">
                <ShieldCheck className="w-4 h-4 text-indigo-400 flex-shrink-0" />
                <span>
                  <strong>Governance Invariant:</strong> Approval != Dispatch. Approving an outreach draft records human authorization only. No automated delivery is triggered.
                </span>
              </div>

              {/* Feedback Alert */}
              {modalFeedback && (
                <div className="px-5 py-2.5 bg-slate-800/80 border-b border-slate-700 text-xs text-slate-200 flex items-center justify-between">
                  <span>{modalFeedback}</span>
                  <button type="button" onClick={() => setModalFeedback(null)} className="text-slate-400 hover:text-slate-100 text-xs font-bold">Dismiss</button>
                </div>
              )}

              {/* Scrollable Body */}
              <div className="p-6 overflow-y-auto space-y-6 text-xs text-slate-300">
                {/* 1. Outreach Drafts Section */}
                <div className="p-4 bg-slate-950/60 border border-slate-800 rounded-xl space-y-4">
                  <div className="flex items-center justify-between flex-wrap gap-2">
                    <div className="flex items-center gap-2">
                      <Mail className="w-4 h-4 text-indigo-400" />
                      <h4 className="font-bold text-slate-100 text-sm">Personalized Outreach Draft</h4>
                    </div>

                    <div className="flex items-center gap-2 flex-wrap">
                      <select
                        value={draftChannel}
                        onChange={(e) => setDraftChannel(e.target.value)}
                        className="px-2 py-1 bg-slate-900 border border-slate-800 rounded text-xs text-slate-200"
                      >
                        <option value="EMAIL">Email</option>
                        <option value="WHATSAPP_DRAFT">WhatsApp Draft</option>
                        <option value="SMS_DRAFT">SMS Draft</option>
                        <option value="CALL_SCRIPT">Call Script</option>
                      </select>

                      <select
                        value={draftLanguage}
                        onChange={(e) => setDraftLanguage(e.target.value as any)}
                        className="px-2 py-1 bg-slate-900 border border-slate-800 rounded text-xs text-slate-200"
                      >
                        <option value="EN">English</option>
                        <option value="BN">বাংলা (Bangla)</option>
                      </select>

                      <button
                        type="button"
                        disabled={isDrafting || activeOutreachBuyer.isSuppressed}
                        onClick={handleGenerateDraft}
                        className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 disabled:bg-slate-800 disabled:text-slate-500 text-white rounded font-semibold transition"
                      >
                        {isDrafting ? 'Generating...' : 'Generate New Draft'}
                      </button>
                    </div>
                  </div>

                  {/* Suppression Warning for Drafts */}
                  {activeOutreachBuyer.isSuppressed && (
                    <div className="p-3 bg-rose-950/40 border border-rose-500/30 rounded-lg text-rose-300 text-xs flex items-center gap-2">
                      <AlertTriangle className="w-4 h-4 text-rose-400 flex-shrink-0" />
                      <span>This buyer is in the Organization Do-Not-Contact registry. Draft generation and approval are prohibited.</span>
                    </div>
                  )}

                  {/* Existing Drafts List */}
                  {buyerDrafts.length > 0 ? (
                    <div className="space-y-4">
                      {buyerDrafts.map((d) => (
                        <div key={d.id} className="p-3 bg-slate-900 border border-slate-800 rounded-xl space-y-2.5">
                          <div className="flex items-center justify-between flex-wrap gap-2">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-slate-200">{d.channel} ({d.language})</span>
                              <span className={`px-2 py-0.5 rounded text-[10px] font-bold border ${
                                d.status === 'APPROVED'
                                  ? 'bg-emerald-500/10 text-emerald-300 border-emerald-500/30'
                                  : d.status === 'PENDING_APPROVAL'
                                  ? 'bg-amber-500/10 text-amber-300 border-amber-500/30'
                                  : d.status === 'REJECTED'
                                  ? 'bg-rose-500/10 text-rose-300 border-rose-500/30'
                                  : d.status === 'READY_FOR_DISPATCH'
                                  ? 'bg-purple-500/10 text-purple-300 border-purple-500/30'
                                  : 'bg-slate-800 text-slate-300 border-slate-700'
                              }`}>
                                {d.status}
                              </span>
                            </div>
                            <span className="text-[11px] text-slate-500">
                              Created {new Date(d.createdAt).toLocaleTimeString()}
                            </span>
                          </div>

                          {d.rejectionReason && (
                            <div className="text-[11px] text-rose-400 bg-rose-950/20 px-2.5 py-1 rounded border border-rose-500/20">
                              Rejection Reason: {d.rejectionReason}
                            </div>
                          )}

                          {editingDraftId === d.id ? (
                            <div className="space-y-2">
                              {d.channel === 'EMAIL' && (
                                <input
                                  type="text"
                                  value={editSubject}
                                  onChange={(e) => setEditSubject(e.target.value)}
                                  className="w-full px-3 py-1.5 bg-slate-950 border border-slate-800 rounded text-slate-200 text-xs"
                                  placeholder="Email Subject"
                                />
                              )}
                              <textarea
                                rows={5}
                                value={editBody}
                                onChange={(e) => setEditBody(e.target.value)}
                                className="w-full px-3 py-2 bg-slate-950 border border-slate-800 rounded text-slate-200 font-sans text-xs"
                              />
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={() => handleSaveDraftEdit(d.id)}
                                  className="px-3 py-1 bg-indigo-600 hover:bg-indigo-500 text-white rounded font-semibold text-xs transition"
                                >
                                  Save Edits
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setEditingDraftId(null)}
                                  className="px-3 py-1 bg-slate-800 hover:bg-slate-700 text-slate-300 rounded text-xs transition"
                                >
                                  Cancel
                                </button>
                              </div>
                            </div>
                          ) : (
                            <div className="space-y-1.5">
                              {d.subject && (
                                <div className="font-semibold text-slate-200 text-xs">
                                  Subject: {d.subject}
                                </div>
                              )}
                              <div className="p-3 bg-slate-950 rounded border border-slate-800 text-slate-300 whitespace-pre-wrap font-sans text-xs leading-relaxed">
                                {d.body}
                              </div>
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingDraftId(d.id);
                                  setEditSubject(d.subject || '');
                                  setEditBody(d.body);
                                }}
                                className="text-[11px] text-indigo-400 hover:text-indigo-300 font-semibold"
                              >
                                Edit Content
                              </button>
                            </div>
                          )}

                          {/* AI Context snapshot audit note */}
                          {d.aiContextSnapshot && (
                            <div className="p-2.5 bg-slate-950/60 rounded border border-slate-800/80 text-[11px] text-slate-400 space-y-1">
                              <span className="font-semibold text-slate-300">Grounding Evidence Snapshot:</span>
                              <div>Verified Intent: {d.aiContextSnapshot.wholesaleIntentEvidence || 'None'}</div>
                              {d.aiContextSnapshot.suggestedRelatedNeeds?.length > 0 && (
                                <div className="italic text-slate-500">
                                  Related Needs (AI Prediction only): {d.aiContextSnapshot.suggestedRelatedNeeds.join(', ')}
                                </div>
                              )}
                            </div>
                          )}

                          {/* Human Approval Controls */}
                          <div className="pt-2 flex flex-wrap items-center justify-between gap-2 border-t border-slate-800">
                            {d.status === 'DRAFT' && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    const res = await apiClient.submitDraftForApproval(missionId, d.id);
                                    setBuyerDrafts(buyerDrafts.map((bd) => (bd.id === d.id ? res.data : bd)));
                                    setModalFeedback('Draft submitted for approval.');
                                  } catch (err: any) {
                                    setModalFeedback(`Error: ${err?.message || 'Failed to submit'}`);
                                  }
                                }}
                                className="px-3 py-1 bg-amber-600 hover:bg-amber-500 text-white rounded font-semibold text-xs transition"
                              >
                                Submit for Approval
                              </button>
                            )}

                            {d.status === 'PENDING_APPROVAL' && (
                              <div className="flex items-center gap-2 flex-wrap">
                                <button
                                  type="button"
                                  onClick={() => handleApproveDraft(d.id)}
                                  className="px-3 py-1 bg-emerald-600 hover:bg-emerald-500 text-white rounded font-semibold text-xs transition"
                                >
                                  Approve Draft (Zero Dispatch)
                                </button>

                                <div className="flex items-center gap-1">
                                  <input
                                    type="text"
                                    placeholder="Rejection reason..."
                                    value={rejectReason}
                                    onChange={(e) => setRejectReason(e.target.value)}
                                    className="px-2 py-1 bg-slate-950 border border-slate-800 rounded text-xs text-slate-200 w-36"
                                  />
                                  <button
                                    type="button"
                                    onClick={() => handleRejectDraft(d.id)}
                                    className="px-3 py-1 bg-rose-600 hover:bg-rose-500 text-white rounded font-semibold text-xs transition"
                                  >
                                    Reject
                                  </button>
                                </div>
                              </div>
                            )}

                            {d.status === 'APPROVED' && (
                              <button
                                type="button"
                                onClick={() => handleMarkReadyForDispatch(d.id)}
                                className="px-3 py-1 bg-purple-600 hover:bg-purple-500 text-white rounded font-semibold text-xs transition"
                              >
                                Mark Ready for Dispatch
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <p className="text-slate-500 text-xs italic">No drafts generated yet. Choose a channel and language to generate.</p>
                  )}
                </div>

                {/* 2. Inbound Reply Classification Simulator */}
                <div className="p-4 bg-slate-950/60 border border-slate-800 rounded-xl space-y-3">
                  <div className="flex items-center gap-2">
                    <MessageSquare className="w-4 h-4 text-emerald-400" />
                    <h4 className="font-bold text-slate-100 text-sm">Inbound Reply Classification (English + Bangla)</h4>
                  </div>
                  <p className="text-slate-400 text-xs">
                    Test inbound buyer response classification. Explicit unsubscribe phrases immediately register organization-scoped suppression.
                  </p>

                  <div className="flex gap-2">
                    <input
                      type="text"
                      placeholder="e.g. 'Price koto?', 'Send catalog', 'What is MOQ?', or 'আর যোগাযোগ করবেন না'..."
                      value={testReplyText}
                      onChange={(e) => setTestReplyText(e.target.value)}
                      className="flex-1 px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                    />
                    <button
                      type="button"
                      disabled={!testReplyText.trim()}
                      onClick={handleTestInboundReply}
                      className="px-3 py-1.5 bg-emerald-600 hover:bg-emerald-500 disabled:bg-slate-800 disabled:text-slate-500 text-white rounded font-semibold transition"
                    >
                      Classify & Ingest
                    </button>
                  </div>

                  {testReplyResult && (
                    <div className="p-3 bg-slate-900 rounded-lg border border-slate-800 space-y-1">
                      <div className="flex items-center justify-between">
                        <span className="font-semibold text-slate-200">
                          Classified Category: <span className="text-emerald-400 font-mono">{testReplyResult.classification}</span>
                        </span>
                        <span className="text-[11px] text-slate-400">
                          Auto-Suppressed: {testReplyResult.autoSuppressed ? 'YES' : 'NO'}
                        </span>
                      </div>
                      {testReplyResult.autoSuppressed && (
                        <div className="text-[11px] text-rose-400 font-semibold flex items-center gap-1 pt-1">
                          <ShieldAlert className="w-3.5 h-3.5" />
                          UNSUBSCRIBE detected: Buyer was immediately added to Organization Do-Not-Contact registry.
                        </div>
                      )}
                    </div>
                  )}
                </div>

                {/* 3. Conversion Lifecycle Tracking (WON / LOST Governance) */}
                <div className="p-4 bg-slate-950/60 border border-slate-800 rounded-xl space-y-3">
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <DollarSign className="w-4 h-4 text-amber-400" />
                      <h4 className="font-bold text-slate-100 text-sm">Conversion Lifecycle Governance</h4>
                    </div>
                    <span className="text-xs text-slate-400">
                      Current Stage: <strong className="text-indigo-400">{activeOutreachBuyer.conversionStage || 'DISCOVERED'}</strong>
                    </span>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="text-[11px] text-slate-400 block mb-1">Target Stage</label>
                      <select
                        value={selectedStage}
                        onChange={(e) => setSelectedStage(e.target.value)}
                        className="w-full px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                      >
                        <option value="DISCOVERED">DISCOVERED</option>
                        <option value="CONTACTED">CONTACTED</option>
                        <option value="REPLIED">REPLIED</option>
                        <option value="INTERESTED">INTERESTED</option>
                        <option value="NOT_INTERESTED">NOT_INTERESTED</option>
                        <option value="FOLLOW_UP">FOLLOW_UP</option>
                        <option value="NEGOTIATING">NEGOTIATING</option>
                        <option value="WON">WON (Commercial Evidence Required)</option>
                        <option value="LOST">LOST (Reason Required)</option>
                      </select>
                    </div>

                    {selectedStage === 'LOST' && (
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">Loss Reason</label>
                        <select
                          value={lostReason}
                          onChange={(e) => setLostReason(e.target.value)}
                          className="w-full px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                        >
                          <option value="PRICE_HIGH">PRICE_HIGH</option>
                          <option value="COMPETITOR_CHOSEN">COMPETITOR_CHOSEN</option>
                          <option value="NO_BUDGET">NO_BUDGET</option>
                          <option value="NO_REPLY">NO_REPLY</option>
                          <option value="OUT_OF_STOCK">OUT_OF_STOCK</option>
                          <option value="NOT_RELEVANT">NOT_RELEVANT</option>
                          <option value="OTHER">OTHER</option>
                        </select>
                      </div>
                    )}
                  </div>

                  {/* Mandatory WON Evidence Form */}
                  {selectedStage === 'WON' && (
                    <div className="p-3 bg-amber-950/20 border border-amber-500/30 rounded-lg space-y-2.5">
                      <div className="flex items-center gap-1.5 text-amber-300 font-semibold text-xs">
                        <AlertCircle className="w-4 h-4 text-amber-400" />
                        <span>WON Rule Enforced: Explicit commercial evidence is mandatory.</span>
                      </div>
                      <div className="grid grid-cols-2 gap-3">
                        <div>
                          <label className="text-[11px] text-slate-400 block mb-1">Deal Value (Numeric)</label>
                          <input
                            type="text"
                            value={wonDealValue}
                            onChange={(e) => setWonDealValue(e.target.value)}
                            className="w-full px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                          />
                        </div>
                        <div>
                          <label className="text-[11px] text-slate-400 block mb-1">Currency</label>
                          <input
                            type="text"
                            value={wonCurrency}
                            onChange={(e) => setWonCurrency(e.target.value)}
                            className="w-full px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                          />
                        </div>
                      </div>
                      <div>
                        <label className="text-[11px] text-slate-400 block mb-1">Verification Notes (Min 10 characters)</label>
                        <input
                          type="text"
                          placeholder="e.g. Received PO-98214 via WhatsApp invoice confirmation"
                          value={wonNotes}
                          onChange={(e) => setWonNotes(e.target.value)}
                          className="w-full px-3 py-1.5 bg-slate-900 border border-slate-800 rounded text-slate-200 text-xs"
                        />
                      </div>
                    </div>
                  )}

                  <div className="flex items-center justify-between pt-2">
                    <button
                      type="button"
                      onClick={handleTransitionStage}
                      className="px-4 py-1.5 bg-amber-600 hover:bg-amber-500 text-white rounded font-semibold text-xs transition"
                    >
                      Update Lifecycle Stage
                    </button>

                    {!activeOutreachBuyer.isSuppressed && (
                      <button
                        type="button"
                        onClick={handleManualSuppress}
                        className="px-3 py-1.5 bg-rose-950/50 hover:bg-rose-900/60 text-rose-300 border border-rose-500/30 rounded text-xs transition font-semibold"
                      >
                        Add to Do-Not-Contact
                      </button>
                    )}
                  </div>
                </div>
              </div>

              {/* Modal Footer */}
              <div className="p-4 border-t border-slate-800 bg-slate-950/50 flex justify-end">
                <button
                  type="button"
                  onClick={() => setActiveOutreachBuyer(null)}
                  className="px-4 py-1.5 bg-slate-800 hover:bg-slate-700 text-slate-200 rounded text-xs font-semibold"
                >
                  Close
                </button>
              </div>
            </div>
          </div>
        )}
      </div>
    </AppShell>
  );
}
