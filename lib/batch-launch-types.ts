import type { BatchPlacements } from "@/lib/batch-placements";

export type BatchMediaFile = {
  id: string;
  name: string;
  path: string;
  mimeType: string;
  size: number;
  width: number | null;
  height: number | null;
  kind: "image" | "video";
  placement: "feed" | "story" | "unknown";
  thumbnailUrl: string | null;
  modifiedTime: string;
};

export type BatchAdGroup = {
  id: string;
  name: string;
  primaryText?: string;
  // Assigned server-side when a format pair is expanded into description variants.
  description?: string;
  matchMethod?: "visual";
  /** Position within the vertical overflow of a 4:5 image, from top (0) to bottom (100). */
  squareCropPosition?: number;
  /** Vertical offsets in percent. null explicitly keeps one video for every placement. */
  videoCrops?: Record<"portrait" | "square", number> | null;
  feedFileId: string | null;
  storyFileId: string | null;
};

export type BatchLaunchPreset = {
  placements?: BatchPlacements;
  id: string;
  name: string;
  dailyBudget: string;
  countries: string[];
  locales: { id: number; name: string }[];
};

export type BatchLaunchCopy = {
  primaryText: string;
  headline: string;
  description: string;
  primaryTexts?: string[];
  headlines?: string[];
  descriptions?: string[];
  landingUrl: string;
  callToAction: string;
  pageId: string;
  instagramId: string;
  urlTags: string;
};

export type BatchDestinationMode = "WEBSITE" | "ON_AD";

export type BatchLeadFormOption = {
  id: string;
  name: string;
  status: string;
  locale?: string | null;
  source: "page" | "template" | "account";
};

export type BatchLeadFormWarning = "pageFormsUnavailable" | "templateFormsUnavailable";

export type BatchLeadFormDiscovery = {
  forms: BatchLeadFormOption[];
  templateFormId: string | null;
  warnings?: BatchLeadFormWarning[];
};

export type BatchTemplateCopySource = {
  id: string;
  name: string;
  status: string;
  copy: BatchLaunchCopy;
  leadFormId?: string | null;
  truncated: boolean;
};

export type BatchCopySuggestion = BatchLaunchCopy & {
  id: string;
  spend: number;
  purchases: number;
  revenue: number;
  adCount: number;
};

export type BatchCampaign = {
  id: string;
  name: string;
  objective: string;
  status: string;
  dailyBudget: number;
  lifetimeBudget: number;
};

export type BatchTemplate = {
  id: string;
  name: string;
  campaignId: string;
  raw: Record<string, unknown>;
};

export type BatchIdentity = { id: string; name: string; legacyId?: string };
export type BatchLaunchIdentities = {
  pages: BatchIdentity[];
  instagramAccounts: BatchIdentity[];
  warnings?: ("directInstagramUnavailable" | "connectedInstagramUnavailable" | "pageInstagramUnavailable")[];
};

export type BatchLaunchAccountContext = {
  folder: { id: string; name: string };
  accounts: { id: string; metaAccountId: string; name: string; currency: string | null }[];
  accountId: string;
  campaigns: BatchCampaign[];
  templates: BatchTemplate[];
  favoriteTemplateIds: string[];
  presets: BatchLaunchPreset[];
  suggestions: BatchCopySuggestion[];
  recentJobs: BatchLaunchJob[];
  metaConfigured: boolean;
};

export type BatchLaunchMedia = {
  files: BatchMediaFile[];
  groups: BatchAdGroup[];
  matchingUnavailable?: boolean;
  ignoredFiles: string[];
};

export type BatchLaunchOptions = Pick<BatchLaunchAccountContext, "campaigns" | "templates">;
export type BatchLaunchContext = BatchLaunchAccountContext & BatchLaunchMedia;

export type BatchLaunchInput = {
  originalMediaOnly?: boolean;
  destinationMode?: BatchDestinationMode;
  leadFormId?: string;
  aiDisclosure?: boolean;
  productExtension?: BatchProductExtension;
  sourceJobId?: string;
  requestId?: string;
  variantLabel?: string;
  activate?: boolean;
  activationBudget?: Pick<BatchCampaign, "dailyBudget" | "lifetimeBudget">;
  accountId: string;
  folderId: string;
  campaignId: string;
  templateId: string;
  name: string;
  settings: Omit<BatchLaunchPreset, "id" | "name">;
  copy: BatchLaunchCopy;
  groups: BatchAdGroup[];
};

export type BatchProductExtension = { catalogId: string; productSetId: string };
export type BatchCatalogOption = { id: string; name: string; productCount: number | null };
export type BatchCatalogWarning = "assignedCatalogsUnavailable" | "ownedCatalogsUnavailable" | "sharedCatalogsUnavailable";
export type BatchCatalogDiscovery = { catalogs: BatchCatalogOption[]; warnings?: BatchCatalogWarning[] };

export type BatchUploadedMedia = {
  uploadBoundLabels?: boolean;
  videoCrops?: Partial<Record<"portrait" | "square", BatchUploadedMedia>>;
  imageHash?: string;
  imageSize?: { width: number; height: number };
  videoId?: string;
  uploadSessionId?: string;
  startOffset?: number;
  endOffset?: number;
  finished?: boolean;
  finishedAt?: string;
  ready?: boolean;
  thumbnailUrl?: string;
};

export type BatchLaunchState = {
  checkEmptyBeforeFirstAd?: boolean;
  validated?: boolean;
  savedAdIds?: string[];
  adsetId?: string;
  media: Record<string, BatchUploadedMedia>;
  ads: Record<string, { creativeId?: string; adId?: string; activated?: boolean;
    originalMediaVerified?: boolean;
    catalogVerified?: boolean; catalogVerifiedFormat?: "SA_COLLECTION"; aiDisclosureVerified?: boolean; leadFormVerified?: boolean }>;
  activationStarted?: boolean;
  activated?: boolean;
  inFlight?: string;
  step: string;
};

export type BatchLaunchJob = {
  retryDraft?: Pick<BatchLaunchInput, "campaignId" | "templateId" | "settings" | "copy" | "sourceJobId" | "variantLabel" | "productExtension" | "originalMediaOnly" | "aiDisclosure" | "destinationMode" | "leadFormId">;
  variantNumber?: number;
  variantLabel?: string | null;
  sourceJobId?: string | null;
  queueEnabled?: boolean;
  controlStatus?: "run" | "pause" | "cancel";
  activate: boolean;
  id: string;
  accountId: string;
  metaAccountId: string;
  folderId: string;
  campaignId: string;
  name: string;
  status: "pending" | "running" | "paused" | "cancelled" | "failed" | "review" | "completed";
  state: BatchLaunchState;
  error: string | null;
  adCount: number;
  fileCount: number;
  updatedAt: string;
  retryAfter?: string | null;
  retryCount?: number;
};

export type BatchVariantDraft = Pick<BatchLaunchInput, "accountId" | "folderId" | "campaignId" | "templateId" | "settings" | "copy" | "groups" | "productExtension" | "originalMediaOnly" | "aiDisclosure" | "destinationMode" | "leadFormId"> & {
  sourceJobId: string;
  sourceName: string;
  requestId: string;
  nextVersion: number;
  files: BatchMediaFile[];
  template: BatchTemplate;
};

export type BatchLaunchVersion = {
  configuredStatus: string | null;
  effectiveStatus: string | null;
  id: string;
  folderId: string;
  accountId: string;
  accountName: string;
  metaAccountId: string;
  campaignId: string;
  campaignName: string;
  name: string;
  variantNumber: number;
  variantLabel: string | null;
  sourceJobId: string | null;
  uploadStatus: BatchLaunchJob["status"];
  createdAt: string;
  error: string | null;
  metaAdsetId: string | null;
  adsetId: string | null;
  metaStatus: "live" | "scheduled" | "found" | null;
  startTime: string | null;
  step: string;
  fileCount: number;
  filesDone: number;
  adCount: number;
  adsDone: number;
};

export type BatchUploadItem = {
  id: string;
  client_id: string;
  client_name: string;
  ad_account_id: string;
  account_name: string;
  meta_account_id: string;
  drive_folder_id: string;
  name: string;
  status: BatchLaunchJob["status"];
  control_status: "run" | "pause" | "cancel";
  queue_enabled: boolean;
  created_at: string;
  updated_at: string;
  queued_at: string;
  error: string | null;
  lease_until: string | null;
  retry_after: string | null;
  retry_count: number;
  step: string;
  adset_id: string | null;
  activate: boolean;
  activated: boolean;
  activation_started: boolean;
  ad_count: number;
  file_count: number;
  ads_done: number;
  files_done: number;
  queue_position: number | null;
};
export type BatchUploadOverview = {
  jobs: BatchUploadItem[];
  total: number;
  page: number;
  clients: { id: string; name: string }[];
  runtime: {
    enabled: boolean;
    scheduler_seen_at: string | null;
    heartbeat_at: string | null;
    last_error: string | null;
  };
};
