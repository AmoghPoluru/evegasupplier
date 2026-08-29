# Design: Supplier Categories + Marketplace Category Filter

Repo: AmoghPoluru/evegasupplier (Payload CMS 3 + Next.js 15 + tRPC + MongoDB)

## Goal
Suppliers (vendors) can belong to multiple categories. The marketplace gets a category
dropdown: no selection = all vendors, a selection = only vendors tagged with that category.

## 1. New collection: `src/collections/Categories.ts`

```ts
export const Categories: CollectionConfig = {
  slug: 'categories',
  admin: { useAsTitle: 'name', defaultColumns: ['name', 'slug', 'parent', 'updatedAt'] },
  access: {
    read: () => true,                                     // public, marketplace needs it
    create: ({ req }) => (req.user as any)?.role === 'admin',
    update: ({ req }) => (req.user as any)?.role === 'admin',
    delete: ({ req }) => (req.user as any)?.role === 'admin',
  },
  fields: [
    { name: 'name', type: 'text', required: true },
    { name: 'slug', type: 'text', required: true, unique: true,
      admin: { description: 'URL-safe identifier, e.g. bridal-wear' } },
    { name: 'description', type: 'textarea' },
    { name: 'parent', type: 'relationship', relationTo: 'categories',
      admin: { description: 'Optional parent category (subcategory support)' } },
  ],
};
```

Notes
- Access pattern mirrors `Vendors.ts` (public read; writes gated), but writes are admin-only
  since categories are platform taxonomy, not vendor-owned data.
- `parent` is unused by the UI in this change; it exists so subcategories can be added later
  without a migration.
- Optional nicety (not required): a `beforeValidate` hook that slugifies `name` when `slug`
  is empty. Left out to keep the diff small — decision point below.

Register in `src/payload.config.ts`: import and append `Categories` to `collections`.
Then `npm run generate:types` (check `package.json` script name) to refresh `payload-types.ts`.

## 2. `src/collections/Vendors.ts`

Add next to the existing `mainProducts` array (which stays untouched):

```ts
{
  name: 'categories',
  type: 'relationship',
  relationTo: 'categories',
  hasMany: true,
  admin: { description: 'Categories this supplier operates in' },
}
```

Also add `'categories'` is *not* added to `admin.defaultColumns` (relationship arrays render
poorly in list view) — skipped intentionally.

## 3. `src/collections/Products.ts`

The existing free-text `category` field (end of `fields`) is **kept as-is**, because
`src/trpc/routers/vendors.ts` (RFQ matching, ~line 779-789) reads `p.category` as a string
and compares it against `rfqs.category`. Removing/retyping it would silently break the
"matched RFQs" filter.

Add a separate relationship field:

```ts
{
  name: 'categoryRef',
  type: 'relationship',
  relationTo: 'categories',
  admin: { description: 'Structured category (preferred; the text `category` field is legacy)' },
}
```

Migration of the text values into `categoryRef` is out of scope here; flagged as follow-up.

## 4. Category filter in `src/trpc/routers/vendors.ts` (`vendors.marketplace.list`)

The `category: z.string().optional()` input already exists and is ignored (there is a
"we'll skip category filter" comment). Replace that comment with:

```ts
if (input.category) {
  const categoryId = await resolveCategoryId(ctx, input.category);
  if (!categoryId) {
    return { vendors: [], totalDocs: 0, totalPages: 0, page: 1 };  // unknown category
  }
  where.categories = { in: [categoryId] };
}
```

- For a `hasMany` relationship on the Mongo adapter, `in: [id]` is the correct operator
  (`contains` is a string operator and does not apply to relationship arrays).
- `resolveCategoryId` accepts either a Mongo ObjectId (used as-is) or a slug (one
  `payload.find({ collection: 'categories', where: { slug: { equals: input.category } } })`).
  Supporting slugs keeps the door open for shareable `?category=bridal-wear` URLs; the UI
  will send ids.
- Unknown category returns an empty page rather than falling back to "all vendors", so the
  UI never silently shows unfiltered results.
- No input → `where.categories` unset → all vendors, exactly as today.

## 5. New router: `src/trpc/routers/categories.ts`

```ts
export const categoriesRouter = createTRPCRouter({
  list: baseProcedure
    .input(z.object({ limit: z.number().min(1).max(200).optional().default(100) }).optional())
    .query(async ({ ctx, input }) => {
      const result = await ctx.payload.find({
        collection: 'categories',
        limit: input?.limit ?? 100,
        sort: 'name',
        depth: 0,
      });
      return { categories: result.docs, totalDocs: result.totalDocs };
    }),
});
```

Registered as `categories: categoriesRouter` in `src/trpc/routers/_app.ts`. `baseProcedure`
(public) is right here — the marketplace is browsable without login in this repo.

## 6. `src/components/marketplace/MarketplaceFilters.tsx`

- Props gain `category: string | undefined` and `onCategoryChange: (v: string | undefined) => void`.
- Add a third `Select` in the existing filters row (same `w-[180px]` styling):
  - value `category ?? 'all'`; `'all'` → `onCategoryChange(undefined)`.
  - Items: `All Categories` + one `SelectItem` per category (`value={c.id}`, label `c.name`).
- Options come from `trpc.categories.list.useQuery({})`. While loading or if the list is
  empty, only "All Categories" renders (the dropdown stays usable, never blank).
- The component is already `'use client'`, so the query fits without restructuring.

## 7. Marketplace pages

`src/app/(app)/page.tsx` and `src/app/(app)/vendors/page.tsx` (near-identical filter blocks):

- `const [category, setCategory] = useState<string | undefined>(undefined);`
- pass `category` into `trpc.vendors.marketplace.list.useQuery({ ... })`.
- `onCategoryChange={(v) => { setCategory(v); setPage(1); }}` — matches how the existing
  filters reset pagination.

## 8. Seed (`src/seed/seed-dress-suppliers.ts`)

Create four categories (Bridal Wear, Ethnic Wear, Cocktail Dresses, Fabrics) before the
vendors, then assign overlapping sets to the two seeded vendors (e.g. vendor1 =
[Bridal, Ethnic], vendor2 = [Cocktail, Fabrics]) so the filter is visibly exercised: each
selection narrows the list, "All Categories" shows both.
Seeding is idempotent-ish: look up by `slug` first, create only if missing.

## Verification plan
- `npm run lint` + `tsc`/build.
- Payload admin: create categories, tag a vendor with 2+ categories.
- Marketplace: default shows all vendors; selecting a category narrows the list; switching
  back to "All Categories" restores it; page resets to 1 on change.
- Regression: vendor RFQ "matched" filter still works (text `category` untouched).

## Open decisions for you
1. Dropdown value: **category id** (proposed) vs **slug** (prettier, URL-shareable). The
   resolver supports both; only the UI's choice is at stake.
2. `Products.category` (text): keep alongside new `categoryRef` (proposed) or migrate now
   and update the RFQ matching logic to compare category ids?
3. Auto-slugify `name` on save in Categories, or require admins to type the slug?
4. Should the category filter also constrain the *products* shown inside each vendor card
   (via `categoryRef`), or only which vendors appear (proposed)?
