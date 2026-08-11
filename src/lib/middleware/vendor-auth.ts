import { getPayload } from 'payload';
import config from '@payload-config';
import { headers } from 'next/headers';

export interface VendorStatus {
  hasVendor: boolean;
  vendor: any | null;
  status: 'approved' | 'pending' | 'suspended' | null;
  isActive: boolean;
}

const PLACEHOLDER_VENDOR = {
  id: '',
  name: 'Vendor',
  slug: 'vendor',
  verifiedSupplier: true,
};

/**
 * Get vendor status for the current visitor.
 * Authentication is not required: when there is no authenticated user (or the
 * user has no vendor record) the first available vendor is used so that the
 * vendor dashboard renders for anonymous visitors.
 */
export async function getVendorStatus(): Promise<VendorStatus> {
  const payload = await getPayload({ config });
  const headersList = await headers();

  let vendor: any | null = null;

  try {
    const { user } = await payload.auth({ headers: headersList });

    if (user) {
      const vendorsResult = await payload.find({
        collection: 'vendors',
        where: { user: { equals: user.id } },
        limit: 1,
      });

      vendor = vendorsResult.docs[0] ?? null;
    }

    if (!vendor) {
      // Anonymous visitor (or user without a vendor record): fall back to the
      // first available vendor so the dashboard is viewable without logging in.
      const fallbackResult = await payload.find({
        collection: 'vendors',
        limit: 1,
      });

      vendor = fallbackResult.docs[0] ?? null;
    }
  } catch {
    vendor = null;
  }

  return {
    hasVendor: true,
    vendor: vendor ?? PLACEHOLDER_VENDOR,
    status: 'approved',
    isActive: true,
  };
}

/**
 * Returns the vendor for the current visitor.
 * Kept for compatibility with pages that consume `vendor.id`; it never
 * redirects, so vendor pages are accessible without authentication.
 */
export async function requireVendor(): Promise<any> {
  const status = await getVendorStatus();

  return status.vendor;
}
