import type {
  AccountDiffPreview,
  AccountDocument,
  AccountQuote,
  AuditCouponLookupResult,
  AuditRun,
  BasketCampaignPromo,
  BasketItemInput,
  BasketOptimizeResult,
  BootstrapData,
  BuyerAccount,
  DiscoverySession,
  DiscoverySourceRunReport,
  DiscoverySourceStatus,
  ModelSlots,
  ModelsPublicView,
  PingResult,
  ProfileDiffPreview,
  ProfileDocument,
  TraceRecord,
  ValidationErrorItem,
} from './types';

export class ApiError extends Error {
  code: string;
  hint?: string;
  details?: ValidationErrorItem[];
  status: number;

  constructor(
    status: number,
    message: string,
    code = 'API_ERROR',
    hint?: string,
    details?: ValidationErrorItem[],
  ) {
    super(message);
    this.status = status;
    this.code = code;
    this.hint = hint;
    this.details = details;
  }
}

let sessionToken = '';

export function setLocalToken(token: string) {
  sessionToken = token;
}

export function getLocalToken(): string {
  return sessionToken;
}

async function request<T>(path: string, init: RequestInit = {}): Promise<T> {
  const headers = new Headers(init.headers);
  if (sessionToken) {
    headers.set('X-BuyLens-Token', sessionToken);
  }
  if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const resp = await fetch(path, { ...init, headers });
  const text = await resp.text();
  let parsed: Record<string, unknown> = {};
  if (text) {
    try {
      parsed = JSON.parse(text) as Record<string, unknown>;
    } catch {
      if (!resp.ok) {
        throw new ApiError(resp.status, text.slice(0, 200));
      }
    }
  }
  if (!resp.ok) {
    throw new ApiError(
      resp.status,
      (parsed.error as string) || `请求失败 (HTTP ${resp.status})`,
      (parsed.code as string) || 'API_ERROR',
      parsed.hint as string | undefined,
      parsed.details as ValidationErrorItem[] | undefined,
    );
  }
  return parsed as T;
}

export const api = {
  async bootstrap(): Promise<BootstrapData> {
    const data = await request<BootstrapData>('/api/bootstrap');
    if (data.local_token) {
      setLocalToken(data.local_token);
    }
    return data;
  },

  listAudits(): Promise<{ runs: AuditRun[] }> {
    return request('/api/audits');
  },

  getAudit(id: string): Promise<{ run: AuditRun }> {
    return request(`/api/audits/${encodeURIComponent(id)}`);
  },

  createAuditForm(
    form: FormData,
    idempotencyKey?: string,
  ): Promise<{ run: AuditRun; deduplicated?: boolean }> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return request('/api/audits', { method: 'POST', body: form, headers });
  },

  createAuditJSON(
    payload: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<{ run: AuditRun; deduplicated?: boolean }> {
    const headers: Record<string, string> = {};
    if (idempotencyKey) headers['Idempotency-Key'] = idempotencyKey;
    return request('/api/audits', {
      method: 'POST',
      body: JSON.stringify(payload),
      headers,
    });
  },

  abortAudit(id: string): Promise<{ run: AuditRun }> {
    return request(`/api/audits/${encodeURIComponent(id)}/abort`, { method: 'POST' });
  },

  patchAudit(id: string, patch: { pinned?: boolean }): Promise<{ run: AuditRun }> {
    return request(`/api/audits/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
  },

  correctFacts(id: string, revision: string, changes: object, save = false): Promise<{ run: AuditRun }> {
    return request(`/api/audits/${encodeURIComponent(id)}/correction`, {
      method: 'POST',
      body: JSON.stringify({ revision, changes, save }),
    });
  },

  deleteAudit(id: string): Promise<{ deleted: string }> {
    return request(`/api/audits/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  reauditSwitchProfile(
    id: string,
    profileId: string,
    opts?: { evaluateAllProfiles?: boolean },
  ): Promise<{ run: AuditRun; instant: boolean }> {
    return request(`/api/audits/${encodeURIComponent(id)}/reaudit`, {
      method: 'POST',
      body: JSON.stringify({
        profile_id: profileId,
        evaluate_all_profiles: Boolean(opts?.evaluateAllProfiles),
        reextract: false,
      }),
    });
  },

  reauditAllMembers(id: string, activeProfileId?: string): Promise<{ run: AuditRun; instant: boolean }> {
    return request(`/api/audits/${encodeURIComponent(id)}/reaudit`, {
      method: 'POST',
      body: JSON.stringify({
        profile_id: activeProfileId || '',
        evaluate_all_profiles: true,
        reextract: false,
      }),
    });
  },

  reauditFull(
    id: string,
    opts: {
      profileId?: string;
      providerOverride?: string;
      userNote?: string;
      files?: File[];
      imageRoles?: string[];
    },
  ): Promise<{ run: AuditRun; instant: boolean }> {
    const fd = new FormData();
    fd.set('reextract', 'true');
    if (opts.profileId) fd.set('profile_id', opts.profileId);
    if (opts.providerOverride) fd.set('provider_override', opts.providerOverride);
    if (opts.userNote) fd.set('user_note', opts.userNote);
    if (opts.imageRoles && opts.imageRoles.length > 0) {
      fd.set('image_roles', JSON.stringify(opts.imageRoles));
    }
    for (const f of opts.files ?? []) {
      fd.append('images', f, f.name || 'supplement.png');
    }
    return request(`/api/audits/${encodeURIComponent(id)}/reaudit`, { method: 'POST', body: fd });
  },

  listProfiles(): Promise<{ profiles: ProfileDocument[] }> {
    return request('/api/profiles');
  },

  getProfileTemplate(): Promise<{ raw_yaml: string }> {
    return request('/api/profiles/template');
  },

  activateProfile(id: string): Promise<ProfileDocument> {
    return request(`/api/profiles/${encodeURIComponent(id)}/activate`, { method: 'POST' });
  },

  nlDraftProfile(payload: {
    instruction: string;
    existing_id?: string;
    provider_override?: string;
  }): Promise<{
    draft: {
      profile_id: string;
      display_name: string;
      summary: string;
      yaml: string;
      provider_id: string;
      model: string;
      trace_id: string;
    };
    preview: ProfileDiffPreview;
  }> {
    return request('/api/profiles/nl-draft', { method: 'POST', body: JSON.stringify(payload) });
  },

  previewProfileDiff(profileId: string, rawYAML: string): Promise<ProfileDiffPreview> {
    return request('/api/profiles/preview-diff', {
      method: 'POST',
      body: JSON.stringify({ profile_id: profileId, raw_yaml: rawYAML }),
    });
  },

  saveProfile(id: string, rawYAML: string): Promise<ProfileDocument> {
    return request(`/api/profiles/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify({ raw_yaml: rawYAML }),
    });
  },

  deleteProfile(id: string): Promise<{ deleted: string }> {
    return request(`/api/profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  getRules(): Promise<{ raw_yaml: string; rules: Record<string, unknown> }> {
    return request('/api/rules');
  },

  saveRules(rawYAML: string): Promise<{ rules: Record<string, unknown> }> {
    return request('/api/rules', { method: 'PUT', body: JSON.stringify({ raw_yaml: rawYAML }) });
  },

  getModels(): Promise<ModelsPublicView> {
    return request('/api/models');
  },

  updateSlots(slots: ModelSlots): Promise<ModelsPublicView> {
    return request('/api/models/slots', { method: 'PUT', body: JSON.stringify(slots) });
  },

  updateProvider(
    id: string,
    patch: Partial<{
      wire: string;
      base_url: string;
      model: string;
      cli_profile: string;
      reasoning_effort: string;
      max_tokens: number;
      timeout_seconds: number;
      supports_vision: boolean;
      supports_json_schema: boolean;
    }>,
  ): Promise<ModelsPublicView> {
    return request(`/api/models/providers/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(patch),
    });
  },

  pingProvider(id: string): Promise<PingResult> {
    return request(`/api/models/providers/${encodeURIComponent(id)}/ping`, { method: 'POST' });
  },

  listTraces(runId = '', limit = 30): Promise<{ traces: TraceRecord[] }> {
    const qs = new URLSearchParams();
    if (runId) qs.set('run_id', runId);
    qs.set('limit', String(limit));
    return request(`/api/traces?${qs.toString()}`);
  },

  listAccounts(): Promise<{ accounts: AccountDocument[] }> {
    return request('/api/accounts');
  },

  previewAccount(payload: {
    account_id?: string;
    raw_yaml?: string;
    account?: BuyerAccount;
  }): Promise<AccountDiffPreview> {
    return request('/api/accounts/preview', { method: 'POST', body: JSON.stringify(payload) });
  },

  saveAccount(
    id: string,
    payload: { raw_yaml?: string; account?: BuyerAccount },
  ): Promise<AccountDocument> {
    return request(`/api/accounts/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload),
    });
  },

  deleteAccount(id: string): Promise<{ deleted: string }> {
    return request(`/api/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },

  addAuditQuote(
    runId: string,
    payload: {
      account_id: string;
      account_label?: string;
      platform?: string;
      sku?: string;
      channel_entry?: string;
      quote_stage?: string;
      observed_total_yuan: string;
      shipping_yuan?: string;
      public_coupon_yuan?: string;
      rebate_estimate_yuan?: string;
      note?: string;
      expires_at?: string;
    },
  ): Promise<{ run: AuditRun; quote: AccountQuote }> {
    return request(`/api/audits/${encodeURIComponent(runId)}/quotes`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  deleteAuditQuote(runId: string, quoteId: string): Promise<{ run: AuditRun }> {
    return request(
      `/api/audits/${encodeURIComponent(runId)}/quotes/${encodeURIComponent(quoteId)}`,
      { method: 'DELETE' },
    );
  },

  optimizeBasket(payload: {
    run_ids?: string[];
    items?: BasketItemInput[];
    account_ids?: string[];
    campaigns?: BasketCampaignPromo[];
  }): Promise<BasketOptimizeResult> {
    return request('/api/basket/optimize', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  generateAuditChecklist(id: string): Promise<{ run: AuditRun }> {
    return request(`/api/audits/${encodeURIComponent(id)}/checklist`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  },

  listDiscoverySources(): Promise<{ sources: DiscoverySourceStatus[] }> {
    return request('/api/discovery/sources');
  },

  testDiscoverySource(id: string): Promise<DiscoverySourceRunReport> {
    return request(`/api/discovery/sources/${encodeURIComponent(id)}/test`, { method: 'POST' });
  },

  autoSearchDiscovery(
    id: string,
    payload: {
      query_index?: number;
      platforms?: string[];
      source_ids?: string[];
      use_ai_rerank?: boolean;
      limit_per_query?: number;
    } = {},
  ): Promise<{
    session: DiscoverySession;
    reports: DiscoverySourceRunReport[];
    added_count: number;
    ai_reranked: boolean;
  }> {
    return request(`/api/discovery/sessions/${encodeURIComponent(id)}/search`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  lookupAuditCoupons(runId: string): Promise<AuditCouponLookupResult> {
    return request(`/api/audits/${encodeURIComponent(runId)}/lookup-coupons`, { method: 'POST' });
  },

  listDiscoverySessions(): Promise<{ sessions: DiscoverySession[] }> {
    return request('/api/discovery/sessions');
  },

  planDiscovery(payload: {
    prompt: string;
    profile_id?: string;
    budget_max_yuan?: string;
    platforms?: string[];
    provider_override?: string;
  }): Promise<{ session: DiscoverySession }> {
    return request('/api/discovery/plan', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  ingestDiscovery(
    id: string,
    payload: {
      account_id?: string;
      default_platform?: string;
      raw_text?: string;
      use_ai_rerank?: boolean;
      provider_override?: string;
    },
  ): Promise<{ session: DiscoverySession; added_count: number; ai_reranked: boolean }> {
    return request(`/api/discovery/sessions/${encodeURIComponent(id)}/ingest`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  },

  promoteDiscoveryCandidate(
    id: string,
    candidateId: string,
    profileId?: string,
  ): Promise<{ run: AuditRun; session: DiscoverySession; existing?: boolean }> {
    return request(`/api/discovery/sessions/${encodeURIComponent(id)}/promote`, {
      method: 'POST',
      body: JSON.stringify({ candidate_id: candidateId, profile_id: profileId || '' }),
    });
  },

  deleteDiscoverySession(id: string): Promise<{ deleted: string }> {
    return request(`/api/discovery/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
  },
};

export function sliceImageURL(runId: string, filename: string): string {
  return `/api/audits/${encodeURIComponent(runId)}/slices/${encodeURIComponent(filename)}`;
}

export function isTerminalStatus(status: string): boolean {
  return status === 'completed' || status === 'failed' || status === 'canceled';
}

export function subscribeAuditStream(
  runId: string,
  onUpdate: (run: AuditRun) => void,
  onDone?: () => void,
): () => void {
  const es = new EventSource(`/api/audits/${encodeURIComponent(runId)}/stream`);
  const handle = (ev: MessageEvent) => {
    try {
      const parsed = JSON.parse(ev.data) as { type: string; run: AuditRun };
      if (parsed.run) {
        onUpdate(parsed.run);
        if (isTerminalStatus(parsed.run.status)) {
          es.close();
          onDone?.();
        }
      }
    } catch {
      // Ignore malformed SSE comment/chunk
    }
  };
  for (const t of ['snapshot', 'stage', 'completed', 'failed', 'canceled']) {
    es.addEventListener(t, handle as EventListener);
  }
  es.onerror = () => {
    if (es.readyState === EventSource.CLOSED) {
      onDone?.();
    }
  };
  return () => es.close();
}
