'use client';

import React, { useCallback, useEffect, useState } from 'react';
import {
  Plus,
  ExternalLink,
  Copy,
  Check,
  Pencil,
  Archive,
  RotateCcw,
  Film,
  Search,
  Loader2,
  AlertCircle,
  Library,
  X
} from 'lucide-react';
import {
  Permissions,
  DEMO_LIBRARY_LANGUAGES,
  DEMO_LIBRARY_LIMITS,
  type DemoLibraryItemDto,
  type ProductDto
} from '@leadmate/shared';
import { useAuth } from '@/lib/auth-context';
import { apiClient } from '@/lib/api-client';
import { demoLibraryApi, type DemoLibraryFilters } from '@/lib/demo-library-api';
import { getSafeExternalUrl } from '@/lib/safe-url';

export const DEMO_LANGUAGE_LABELS: Record<string, string> = {
  en: 'English',
  de: 'German',
  fr: 'French',
  bn: 'Bangla',
  es: 'Spanish',
  it: 'Italian',
  nl: 'Dutch'
};

export function languageLabel(code: string): string {
  return DEMO_LANGUAGE_LABELS[code] ?? code.toUpperCase();
}

/** Copies text to the clipboard; resolves false when the browser refuses. */
export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

interface FormState {
  title: string;
  productId: string;
  demoUrl: string;
  mediaUrl: string;
  description: string;
  industries: string;
  language: string;
  sortOrder: string;
}

const EMPTY_FORM: FormState = {
  title: '',
  productId: '',
  demoUrl: '',
  mediaUrl: '',
  description: '',
  industries: '',
  language: 'en',
  sortOrder: '0'
};

function formFromItem(item: DemoLibraryItemDto): FormState {
  return {
    title: item.title,
    productId: item.productId ?? '',
    demoUrl: item.demoUrl,
    mediaUrl: item.mediaUrl ?? '',
    description: item.description ?? '',
    industries: item.industries.join(', '),
    language: item.language,
    sortOrder: String(item.sortOrder)
  };
}

export function parseIndustryInput(value: string): string[] {
  return value
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

const inputClass =
  'w-full px-3 py-1.5 rounded-lg bg-slate-950 border border-slate-700 text-slate-100 text-xs focus:ring-2 focus:ring-cyan-500 focus:outline-none';

function DemoForm({
  products,
  initial,
  editingId,
  onCancel,
  onSaved
}: {
  products: ProductDto[];
  initial: FormState;
  editingId: string | null;
  onCancel: () => void;
  onSaved: (item: DemoLibraryItemDto) => void;
}) {
  const [form, setForm] = useState<FormState>(initial);
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const set = (key: keyof FormState) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((prev) => ({ ...prev, [key]: e.target.value }));

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setIsSaving(true);
    const payload = {
      title: form.title,
      productId: form.productId || null,
      demoUrl: form.demoUrl,
      mediaUrl: form.mediaUrl || null,
      description: form.description || null,
      industries: parseIndustryInput(form.industries),
      language: form.language,
      sortOrder: Number(form.sortOrder) || 0
    };
    try {
      const saved = editingId ? await demoLibraryApi.update(editingId, payload) : await demoLibraryApi.create(payload);
      onSaved(saved);
    } catch (err: any) {
      setError(err?.message || 'Could not save the demo');
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      aria-label={editingId ? 'Edit demo' : 'Add demo'}
      className="p-4 rounded-xl bg-slate-950/80 border border-cyan-900/60 space-y-3"
    >
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-semibold text-white">{editingId ? 'Edit demo' : 'Add a demo'}</h3>
        <button type="button" onClick={onCancel} className="text-slate-400 hover:text-white" aria-label="Close form">
          <X className="w-4 h-4" />
        </button>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <label className="space-y-1 text-xs text-slate-300">
          <span>Title *</span>
          <input
            required
            maxLength={DEMO_LIBRARY_LIMITS.TITLE_MAX}
            value={form.title}
            onChange={set('title')}
            placeholder="StoreMate for restaurants"
            className={inputClass}
          />
        </label>
        <label className="space-y-1 text-xs text-slate-300">
          <span>Product</span>
          <select value={form.productId} onChange={set('productId')} className={inputClass}>
            <option value="">No product (general)</option>
            {products.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label className="space-y-1 text-xs text-slate-300">
          <span>Demo link (https) *</span>
          <input
            required
            type="url"
            maxLength={DEMO_LIBRARY_LIMITS.URL_MAX}
            value={form.demoUrl}
            onChange={set('demoUrl')}
            placeholder="https://demo.example.com/restaurant"
            className={inputClass}
          />
        </label>
        <label className="space-y-1 text-xs text-slate-300">
          <span>Image or video link (https)</span>
          <input
            type="url"
            maxLength={DEMO_LIBRARY_LIMITS.URL_MAX}
            value={form.mediaUrl}
            onChange={set('mediaUrl')}
            placeholder="https://youtu.be/..."
            className={inputClass}
          />
        </label>
        <label className="space-y-1 text-xs text-slate-300">
          <span>Industries / needs (comma separated)</span>
          <input
            value={form.industries}
            onChange={set('industries')}
            placeholder="restaurant, cafe, bakery"
            className={inputClass}
          />
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="space-y-1 text-xs text-slate-300">
            <span>Language</span>
            <select value={form.language} onChange={set('language')} className={inputClass}>
              {DEMO_LIBRARY_LANGUAGES.map((code) => (
                <option key={code} value={code}>
                  {languageLabel(code)}
                </option>
              ))}
            </select>
          </label>
          <label className="space-y-1 text-xs text-slate-300">
            <span>Order</span>
            <input
              type="number"
              min={0}
              max={DEMO_LIBRARY_LIMITS.SORT_ORDER_MAX}
              value={form.sortOrder}
              onChange={set('sortOrder')}
              className={inputClass}
            />
          </label>
        </div>
      </div>

      <label className="block space-y-1 text-xs text-slate-300">
        <span>Description</span>
        <textarea
          rows={2}
          maxLength={DEMO_LIBRARY_LIMITS.DESCRIPTION_MAX}
          value={form.description}
          onChange={set('description')}
          placeholder="What the customer sees in this demo"
          className={inputClass}
        />
      </label>

      {error && (
        <p role="alert" className="text-xs text-rose-300 flex items-center gap-1.5">
          <AlertCircle className="w-3.5 h-3.5" /> {error}
        </p>
      )}

      <div className="flex justify-end gap-2">
        <button type="button" onClick={onCancel} className="px-3 py-1.5 text-xs rounded-lg bg-slate-800 text-slate-200 border border-slate-700">
          Cancel
        </button>
        <button
          type="submit"
          disabled={isSaving}
          className="px-3 py-1.5 text-xs font-semibold rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white disabled:opacity-50 flex items-center gap-1.5"
        >
          {isSaving && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
          {editingId ? 'Save changes' : 'Add demo'}
        </button>
      </div>
    </form>
  );
}

export function DemoLibraryPanel() {
  const { hasPermission } = useAuth();
  const canManage = hasPermission(Permissions.DEMOS_MANAGE);

  const [items, setItems] = useState<DemoLibraryItemDto[]>([]);
  const [products, setProducts] = useState<ProductDto[]>([]);
  const [filters, setFilters] = useState<DemoLibraryFilters>({ status: 'ACTIVE' });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [formMode, setFormMode] = useState<{ id: string | null; initial: FormState } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const load = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      setItems(await demoLibraryApi.list(filters));
    } catch (err: any) {
      setError(err?.message || 'Could not load demos');
      setItems([]);
    } finally {
      setIsLoading(false);
    }
  }, [filters]);

  useEffect(() => {
    load();
  }, [load]);

  useEffect(() => {
    apiClient
      .listProducts({ limit: 100 })
      .then((res) => setProducts(res.products))
      .catch(() => setProducts([]));
  }, []);

  const handleCopy = async (item: DemoLibraryItemDto) => {
    if (await copyText(item.demoUrl)) {
      setCopiedId(item.id);
      setTimeout(() => setCopiedId(null), 2000);
    }
  };

  const handleArchiveToggle = async (item: DemoLibraryItemDto) => {
    setBusyId(item.id);
    try {
      await demoLibraryApi.update(item.id, { status: item.status === 'ARCHIVED' ? 'ACTIVE' : 'ARCHIVED' });
      await load();
    } catch (err: any) {
      setError(err?.message || 'Could not change the demo');
    } finally {
      setBusyId(null);
    }
  };

  const setFilter = (key: keyof DemoLibraryFilters) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) =>
    setFilters((prev) => ({ ...prev, [key]: e.target.value || undefined }));

  return (
    <div className="space-y-4">
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 text-slate-500" />
          <input
            aria-label="Search demos"
            placeholder="Search demos by title or description..."
            value={filters.q ?? ''}
            onChange={setFilter('q')}
            className="w-full pl-9 pr-3 py-2 bg-slate-950 border border-slate-800 rounded-lg text-sm text-slate-100 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-cyan-500"
          />
        </div>
        <select aria-label="Filter by product" value={filters.productId ?? ''} onChange={setFilter('productId')} className={`${inputClass} md:w-44 py-2`}>
          <option value="">All products</option>
          {products.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <input
          aria-label="Filter by industry"
          placeholder="Industry, e.g. restaurant"
          value={filters.industry ?? ''}
          onChange={setFilter('industry')}
          className={`${inputClass} md:w-44 py-2`}
        />
        <select aria-label="Filter by language" value={filters.language ?? ''} onChange={setFilter('language')} className={`${inputClass} md:w-36 py-2`}>
          <option value="">All languages</option>
          {DEMO_LIBRARY_LANGUAGES.map((code) => (
            <option key={code} value={code}>
              {languageLabel(code)}
            </option>
          ))}
        </select>
        <select aria-label="Filter by status" value={filters.status ?? 'ACTIVE'} onChange={setFilter('status')} className={`${inputClass} md:w-32 py-2`}>
          <option value="ACTIVE">Active</option>
          <option value="ARCHIVED">Archived</option>
          <option value="ALL">All</option>
        </select>
        {canManage && (
          <button
            onClick={() => setFormMode({ id: null, initial: EMPTY_FORM })}
            className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-cyan-600 hover:bg-cyan-500 text-white flex items-center gap-1.5 whitespace-nowrap"
          >
            <Plus className="w-4 h-4" /> Add demo
          </button>
        )}
      </div>

      {formMode && (
        <DemoForm
          key={formMode.id ?? 'new'}
          products={products}
          initial={formMode.initial}
          editingId={formMode.id}
          onCancel={() => setFormMode(null)}
          onSaved={() => {
            setFormMode(null);
            load();
          }}
        />
      )}

      {isLoading && items.length === 0 ? (
        <div className="py-16 text-center text-sm text-slate-400">
          <Loader2 className="w-6 h-6 animate-spin mx-auto text-cyan-400 mb-2" /> Loading demos...
        </div>
      ) : error ? (
        <div role="alert" className="p-4 rounded-xl bg-rose-500/10 border border-rose-500/20 text-sm text-rose-300">
          {error}
        </div>
      ) : items.length === 0 ? (
        <div className="py-14 text-center border border-dashed border-slate-800 rounded-xl bg-slate-950/40 p-8 space-y-2">
          <Library className="w-10 h-10 mx-auto text-slate-600" />
          <h3 className="text-base font-semibold text-white">No demos yet</h3>
          <p className="text-sm text-slate-400 max-w-md mx-auto">
            Add a demo link for StoreMate CRM or one of your products, tag the industries it suits and its language. Each
            lead page then suggests the demos that fit that customer.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-4">
          {items.map((item) => {
            const demoLink = getSafeExternalUrl(item.demoUrl);
            const mediaLink = getSafeExternalUrl(item.mediaUrl);
            return (
              <article
                key={item.id}
                className={`p-4 rounded-xl border bg-slate-950/70 space-y-3 ${
                  item.status === 'ARCHIVED' ? 'border-slate-800 opacity-60' : 'border-slate-800 hover:border-cyan-800/60'
                }`}
              >
                <div className="space-y-1">
                  <div className="flex items-start justify-between gap-2">
                    <h3 className="text-sm font-semibold text-white">{item.title}</h3>
                    <span className="shrink-0 px-1.5 py-0.5 rounded bg-slate-800 border border-slate-700 text-[10px] font-mono uppercase text-slate-300">
                      {item.language}
                    </span>
                  </div>
                  <p className="text-[11px] text-cyan-300">{item.productName ?? 'General'}</p>
                  {item.status === 'ARCHIVED' && <p className="text-[10px] uppercase text-amber-400">Archived</p>}
                </div>
                {item.description && <p className="text-xs text-slate-400 line-clamp-3">{item.description}</p>}
                {item.industries.length > 0 && (
                  <div className="flex flex-wrap gap-1">
                    {item.industries.map((tag) => (
                      <span key={tag} className="px-1.5 py-0.5 rounded bg-cyan-500/10 border border-cyan-500/20 text-[10px] text-cyan-200">
                        {tag}
                      </span>
                    ))}
                  </div>
                )}
                <div className="flex flex-wrap items-center gap-1.5 pt-1">
                  {demoLink && (
                    <a
                      href={demoLink.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 text-xs rounded-lg bg-cyan-500/10 hover:bg-cyan-500/20 text-cyan-300 border border-cyan-500/20 flex items-center gap-1"
                    >
                      <ExternalLink className="w-3 h-3" /> Preview
                    </a>
                  )}
                  <button
                    onClick={() => handleCopy(item)}
                    className="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1"
                  >
                    {copiedId === item.id ? <Check className="w-3 h-3 text-emerald-400" /> : <Copy className="w-3 h-3" />}
                    {copiedId === item.id ? 'Copied' : 'Copy link'}
                  </button>
                  {mediaLink && (
                    <a
                      href={mediaLink.href}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="px-2.5 py-1 text-xs rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-200 border border-slate-700 flex items-center gap-1"
                    >
                      <Film className="w-3 h-3" /> Image / video
                    </a>
                  )}
                  {canManage && (
                    <>
                      <button
                        onClick={() => setFormMode({ id: item.id, initial: formFromItem(item) })}
                        className="px-2.5 py-1 text-xs rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 flex items-center gap-1"
                      >
                        <Pencil className="w-3 h-3" /> Edit
                      </button>
                      <button
                        onClick={() => handleArchiveToggle(item)}
                        disabled={busyId === item.id}
                        className="px-2.5 py-1 text-xs rounded-lg bg-slate-900 hover:bg-slate-800 text-slate-300 border border-slate-800 flex items-center gap-1 disabled:opacity-50"
                      >
                        {item.status === 'ARCHIVED' ? <RotateCcw className="w-3 h-3" /> : <Archive className="w-3 h-3" />}
                        {item.status === 'ARCHIVED' ? 'Restore' : 'Archive'}
                      </button>
                    </>
                  )}
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
