export type ActiveTab = "missions" | "compare" | "checkout" | "profiles";

export interface StaleErrorInfo {
  proposalId: string;
  message: string;
  reDiff: Array<Record<string, any>>;
}

export interface ProfileDraft {
  displayName: string;
  relation: string;
  demographics: Record<string, string>;
  principlesText: string;
  preferredChannelsText: string;
  trustedBrandsText: string;
  globalRules: {
    avoidBrandsText: string;
    bannedKeywordsText: string;
    minTrustTier: string;
  };
  style: {
    preferredColorsText: string;
    avoidStyleTagsText: string;
    targetVibe: string;
    existingWardrobeText: string;
  };
  laundry: {
    machineWashOnly: boolean;
    usesDryer: boolean;
    notes: string;
  };
  notes: string;
  setActiveOnCreate: boolean;
}

export interface WorkbenchState {
  activeTab: ActiveTab;
  userSelectedTab: boolean;
  hasExplicitView: boolean;
  pendingCalls: number;
  hostToolRunning: boolean;
  checkoutSeq: number;
  compareSeq: number;
  error?: string;
  notice?: string;
  // L2 Missions
  missions: Array<Record<string, any>>;
  selectedMissionId?: string;
  missionMemberFilter: string;
  // Compare groups
  compareMissionFilter: string; // "" = all, "__unfiled__" = legacy NULL, or missionId
  unfiledGroupCount: number;
  groups: Array<{
    compareGroup: string;
    count: number;
    passCount: number;
    bestNetPriceCents: number;
  }>;
  selectedGroup?: string;
  candidates: Array<Record<string, any>>;
  // L3 Wallets & checkout solver
  wallets: Array<Record<string, any>>;
  checkoutItems: Array<Record<string, any>>;
  checkedItemIds: Set<string>;
  walletPlatform: string;
  allowSplitOrders: boolean;
  thresholdMode: "before_cash_subsidy" | "after_cash_subsidy";
  checkoutPlan?: Record<string, any>;
  // L1 Multi-member profiles & proposals
  profiles: Array<Record<string, any>>;
  activeProfileId: string;
  editingProfileId: string;
  creatingNewMember: boolean;
  pendingProposals: Array<Record<string, any>>;
  staleProposalError?: StaleErrorInfo;
  // UI preservation & safety guards
  openFolds: Set<string>;
  isProfileDirty: boolean;
  profileDraft: ProfileDraft | null;
  confirmDeleteId: string | null;
  dirtyConfirmLabel?: string;
  pendingDirtyAction: (() => void) | null;
}

export const state: WorkbenchState = {
  activeTab: "profiles",
  userSelectedTab: false,
  hasExplicitView: false,
  pendingCalls: 0,
  hostToolRunning: false,
  checkoutSeq: 0,
  compareSeq: 0,
  missions: [],
  missionMemberFilter: "",
  compareMissionFilter: "",
  unfiledGroupCount: 0,
  groups: [],
  candidates: [],
  wallets: [],
  checkoutItems: [],
  checkedItemIds: new Set<string>(),
  walletPlatform: "taobao",
  allowSplitOrders: true,
  thresholdMode: "before_cash_subsidy",
  profiles: [],
  activeProfileId: "me",
  editingProfileId: "me",
  creatingNewMember: false,
  pendingProposals: [],
  openFolds: new Set<string>(),
  isProfileDirty: false,
  profileDraft: null,
  confirmDeleteId: null,
  pendingDirtyAction: null,
};

export function isBusy(): boolean {
  return state.pendingCalls > 0 || state.hostToolRunning;
}

export function clearProfileDraftState(): void {
  state.isProfileDirty = false;
  state.profileDraft = null;
  state.dirtyConfirmLabel = undefined;
  state.pendingDirtyAction = null;
}

export function memberDisplayName(memberId?: string): string {
  if (!memberId) return "未知成员";
  const found = state.profiles.find((p) => p.id === memberId);
  return found?.displayName ? String(found.displayName) : memberId;
}

export function pickDefaultLandingTab(): ActiveTab {
  const hasActiveMission = state.missions.some((m) => m.status === "active");
  if (hasActiveMission) return "missions";
  if (state.checkoutPlan) return "checkout";
  if (state.candidates.length > 0) return "compare";
  return "profiles";
}

export function ingestPayload(payload: Record<string, any> | undefined, isInitialBoot = false): void {
  if (!payload || typeof payload !== "object") return;

  const preserveCompareFromBoot =
    isInitialBoot && (Boolean(state.selectedGroup) || state.candidates.length > 0);
  const preserveTabForDirtyForm = state.activeTab === "profiles" && state.isProfileDirty;

  if (Array.isArray(payload.missions)) {
    state.missions = payload.missions;
    if (
      !state.selectedMissionId ||
      !state.missions.some((m) => m.id === state.selectedMissionId)
    ) {
      state.selectedMissionId =
        state.missions.find((m) => m.status === "active")?.id ?? state.missions[0]?.id;
    }
  }
  if (payload.mission && typeof payload.mission === "object" && payload.mission.id) {
    const id = String(payload.mission.id);
    const idx = state.missions.findIndex((m) => m.id === id);
    if (idx >= 0) state.missions[idx] = payload.mission;
    else state.missions = [payload.mission, ...state.missions];
    state.selectedMissionId = id;
  }

  if (Array.isArray(payload.pendingProposals)) {
    state.pendingProposals = payload.pendingProposals;
  }

  if (typeof payload.unfiledGroupCount === "number") {
    state.unfiledGroupCount = payload.unfiledGroupCount;
  }

  if (payload.view === "checkout" || payload.subOrders) {
    const plan = payload.plan ?? payload;
    state.checkoutPlan = plan;
    if (Array.isArray(payload.inputItems) && payload.inputItems.length > 0) {
      state.checkoutItems = payload.inputItems;
      state.checkedItemIds = new Set(payload.inputItems.map((x: any) => String(x.id)));
    }
    if (payload.walletPlatform) state.walletPlatform = String(payload.walletPlatform);
    if (typeof payload.allowSplitOrders === "boolean") {
      state.allowSplitOrders = payload.allowSplitOrders;
    }
    if (payload.thresholdMode) state.thresholdMode = payload.thresholdMode;
    if (!preserveTabForDirtyForm) {
      state.activeTab = "checkout";
      state.hasExplicitView = true;
    }
  }

  if (Array.isArray(payload.profiles)) {
    state.profiles = payload.profiles;
    if (payload.activeProfileId) {
      state.activeProfileId = String(payload.activeProfileId);
    }
    if (!state.creatingNewMember) {
      const stillExists = state.profiles.some((p) => p.id === state.editingProfileId);
      if (!stillExists) {
        state.editingProfileId = state.activeProfileId || state.profiles[0]?.id || "me";
      }
    }
  } else if (payload.profile && typeof payload.profile === "object" && payload.profile.id) {
    // Compact shopping_profile response: merge target profile into local profiles list
    const target = payload.profile;
    const idx = state.profiles.findIndex((p) => p.id === target.id);
    if (idx >= 0) state.profiles[idx] = target;
    else state.profiles = [...state.profiles, target];
    if (payload.activeProfileId) state.activeProfileId = String(payload.activeProfileId);
  }

  if (payload.view === "profiles") {
    if (!preserveTabForDirtyForm) {
      state.activeTab = "profiles";
      state.hasExplicitView = true;
      if (payload.profile?.id) {
        state.editingProfileId = String(payload.profile.id);
        state.creatingNewMember = false;
      }
    }
  }

  if (Array.isArray(payload.groups) && !preserveCompareFromBoot) {
    state.groups = payload.groups;
  }
  if (Array.isArray(payload.wallets)) {
    state.wallets = payload.wallets;
  }
  if (
    state.checkoutItems.length === 0 &&
    Array.isArray(payload.savedCartItems) &&
    payload.savedCartItems.length > 0
  ) {
    state.checkoutItems = payload.savedCartItems;
    state.checkedItemIds = new Set(
      payload.savedCartItems.slice(0, 3).map((x: any) => String(x.id)),
    );
    if (payload.walletPlatform) state.walletPlatform = String(payload.walletPlatform);
  }
  if (Array.isArray(payload.candidates) && !preserveCompareFromBoot) {
    state.candidates = payload.candidates;
    if (payload.compareGroup) {
      state.selectedGroup = String(payload.compareGroup);
    } else if (payload.candidates.length === 0 && !payload.compareGroup) {
      state.selectedGroup = undefined;
    }
  }
  if (payload.missionId !== undefined && !preserveCompareFromBoot) {
    state.compareMissionFilter = String(payload.missionId || "");
  }
  if (payload.view === "compare" && !preserveTabForDirtyForm) {
    state.activeTab = "compare";
    state.hasExplicitView = true;
  }

  if (payload.view === "missions" && !preserveTabForDirtyForm) {
    state.activeTab = "missions";
    state.hasExplicitView = true;
  } else if (payload.view === "workbench" && !preserveTabForDirtyForm) {
    state.activeTab = pickDefaultLandingTab();
  } else if (
    isInitialBoot &&
    !state.userSelectedTab &&
    !state.hasExplicitView &&
    !preserveTabForDirtyForm
  ) {
    state.activeTab = pickDefaultLandingTab();
  }
}
