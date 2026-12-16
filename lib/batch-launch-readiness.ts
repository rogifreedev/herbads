import { normalizeBatchCopy } from "@/lib/batch-launch-copy";
import { placementIssue, type BatchPlacements } from "@/lib/batch-placements";
import { budgetMinorUnits, normalizeBatchCurrency } from "@/lib/batch-launch-plan";
import type { BatchDestinationMode, BatchLaunchCopy, BatchLaunchIdentities } from "@/lib/batch-launch-types";

export const batchLaunchBlockerTargets = {
  catalog: "launch-catalog",
  catalogObjective: "launch-catalog",
  meta: "launch-account",
  currency: "launch-account",
  mediaLoading: "launch-media",
  mediaError: "launch-media",
  optionsLoading: "launch-options",
  optionsError: "launch-options",
  copyLoading: "launch-copy",
  copyError: "launch-copy",
  campaign: "launch-campaign",
  template: "launch-template",
  media: "launch-media",
  imageTooLarge: "launch-media",
  videoTooLarge: "launch-media",
  matching: "launch-matching-review",
  countries: "country-search",
  invalidPlacements: "launch-placements",
  facebookRequired: "launch-placements",
  facebookFeedRequired: "launch-placements",
  threadsRequiresFeed: "launch-placements",
  primaryText: "launch-text",
  headline: "launch-headline",
  page: "launch-pageId",
  instagram: "launch-instagramId",
  identitiesLoading: "launch-identities",
  identitiesError: "launch-identities",
  landingUrl: "launch-landingUrl",
  leadCampaign: "launch-campaign",
  leadForm: "launch-lead-form",
  budget: "launch-budget"
} as const;

type Readiness = {
  productExtensionEnabled?: boolean;
  productExtensionReady?: boolean;
  productExtensionSupported?: boolean;
  metaConfigured: boolean;
  mediaReady: boolean;
  imageTooLarge?: boolean;
  videoTooLarge?: boolean;
  mediaError?: string;
  optionsLoading: boolean;
  optionsError?: string;
  copyLoading: boolean;
  copyError?: string;
  hasActiveCampaign: boolean;
  hasTemplate: boolean;
  adCount: number;
  unreviewedMatching: boolean;
  countries: readonly string[];
  placements?: BatchPlacements;
  copy: BatchLaunchCopy;
  campaignBudget: boolean;
  dailyBudget: string;
  currency: string | null;
  identities?: BatchLaunchIdentities;
  identitiesLoading?: boolean;
  identitiesError?: string;
  destinationMode?: BatchDestinationMode;
  isLeadCampaign?: boolean;
  leadFormId?: string;
  leadFormsLoading?: boolean;
};

// The displayed reasons and both submit buttons must use the same readiness checks.
export function getBatchLaunchBlockers(value: Readiness) {
  const reasons: (keyof typeof batchLaunchBlockerTargets)[] = [];
  if (value.productExtensionEnabled) {
    if (!value.productExtensionSupported) reasons.push("catalogObjective");
    if (!value.productExtensionReady) reasons.push("catalog");
  }
  if (!value.metaConfigured) reasons.push("meta");
  const currency = normalizeBatchCurrency(value.currency);
  if (!currency) reasons.push("currency");
  if (!value.mediaReady) reasons.push(value.mediaError ? "mediaError" : "mediaLoading");
  if (value.copyLoading) reasons.push("copyLoading");
  else if (value.copyError) reasons.push("copyError");
  if (!value.hasActiveCampaign) reasons.push("campaign");
  if (!value.hasTemplate) reasons.push("template");
  if (value.mediaReady && !value.adCount) reasons.push("media");
  if (value.imageTooLarge) reasons.push("imageTooLarge");
  if (value.videoTooLarge) reasons.push("videoTooLarge");
  if (value.unreviewedMatching) reasons.push("matching");
  if (!value.countries.length) reasons.push("countries");
  const issue = placementIssue(value.placements);
  if (issue) reasons.push(issue);
  const copy = normalizeBatchCopy(value.copy);
  if (!copy.primaryText) reasons.push("primaryText");
  if (!copy.headline) reasons.push("headline");
  if (
    !/^\d+$/.test(copy.pageId) ||
    (value.identities && !value.identities.pages.some((item) => item.id === copy.pageId))
  )
    reasons.push("page");
  if (
    copy.instagramId &&
    value.identities &&
    !value.identities.instagramAccounts.some((item) => item.id === copy.instagramId)
  )
    reasons.push("instagram");
  if (value.destinationMode === "ON_AD") {
    // Instant Form ads keep users inside Meta, so no landing URL is required.
    if (value.hasActiveCampaign && value.isLeadCampaign === false) reasons.push("leadCampaign");
    if (!/^\d+$/.test(value.leadFormId ?? "") || value.leadFormsLoading) reasons.push("leadForm");
  } else {
    try {
      const url = new URL(copy.landingUrl);
      if (!["https:", "http:"].includes(url.protocol) || url.username || url.password) reasons.push("landingUrl");
    } catch {
      reasons.push("landingUrl");
    }
  }
  if (!value.campaignBudget && currency) {
    try {
      budgetMinorUnits(value.dailyBudget, currency);
    } catch {
      reasons.push("budget");
    }
  }
  return reasons;
}
