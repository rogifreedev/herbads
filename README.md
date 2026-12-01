# Herb Ads

Creative Intelligence Webapp fuer Meta Ads mit Next.js, Vercel, Supabase, Supabase Vector und AI Analyse.

## Start

Empfohlen: Node.js 20 verwenden.

```bash
npm install
npm run dev
```

## Dokumente

- `PRODUCT.md`: Produktumfang und MVP
- `IMPLEMENTATION_PLAN.md`: technische Umsetzung
- `DESIGN_SYSTEM.md`: Herb-Media UX, Farben, Fonts und Layout
- `DECISIONS.md`: technische Entscheidungen

## GitHub

Repository: `https://github.com/rogifreedev/herbads`

## Optional Catalog Products In Batch Ads

The batch form can opt in to a product row below a single image/video using Meta's
[Product Extensions API](https://developers.facebook.com/documentation/ads-commerce/marketing-api/advantage-catalog-ads/product-extensions).
This is not a carousel creative or an Instant Experience. Meta determines delivery
of the product row by placement and eligibility; it is not guaranteed on every impression.

- Disabled by default, with explicit `product_extensions.enroll_status=OPT_OUT`.
- Enabled: `creative_sourcing_spec.associated_product_set_id` plus explicit `OPT_IN`.
- Supports Sales/Traffic website campaigns. The existing pixel, optimization, budget,
  media placement matching and text variants remain unchanged.
- Catalog discovery combines the selected ad account's business (`owned_product_catalogs`
  and `client_product_catalogs`) with the connected system user's `assigned_product_catalogs`.
  Shopify/partner catalogs can be directly assigned without belonging to the account's
  owner business. Only Meta-authorized catalog sources are listed; HERBAds validates
  the client/account on each request. Catalog selection remains explicit, never based
  on a name match. Partial source failures display warnings while preserving available
  catalogs; a failure without usable results is not treated as an empty catalog.
- Product-set membership and non-empty sets are checked before queueing and again
  by the worker. Configuration is stored in the existing job JSON payload and
  carried into editable versions and cancelled-upload drafts. No migration needed.
- Reference-adset selection alone does not opt in. Changing ad account resets it.

Tests: `npm test` and `node scripts/batch-launch-smoke.mjs`. The smoke test uses
isolated fixtures; it does not create real Meta ads.
