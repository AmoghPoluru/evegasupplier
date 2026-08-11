import { getPayload } from 'payload';
import config from '@payload-config';
import { headers } from 'next/headers';

export interface BuyerStatus {
  hasBuyer: boolean;
  buyer: any | null;
  status: 'approved' | 'pending' | 'suspended' | null;
  isActive: boolean;
}

const PLACEHOLDER_BUYER = {
  id: '',
  companyName: 'Buyer',
  verifiedBuyer: true,
};

/**
 * Get buyer status for the current visitor.
 * Authentication is not required: when there is no authenticated user (or the
 * user has no buyer record) the first available buyer is used so that the
 * buyer dashboard renders for anonymous visitors.
 */
export async function getBuyerStatus(): Promise<BuyerStatus> {
  const payload = await getPayload({ config });
  const headersList = await headers();

  let buyer: any | null = null;

  try {
    const { user } = await payload.auth({ headers: headersList });

    if (user) {
      const buyersResult = await payload.find({
        collection: 'buyers' as any,
        where: { user: { equals: user.id } },
        limit: 1,
      });

      buyer = buyersResult.docs[0] ?? null;
    }

    if (!buyer) {
      // Anonymous visitor (or user without a buyer record): fall back to the
      // first available buyer so the dashboard is viewable without logging in.
      const fallbackResult = await payload.find({
        collection: 'buyers' as any,
        limit: 1,
      });

      buyer = fallbackResult.docs[0] ?? null;
    }
  } catch {
    buyer = null;
  }

  return {
    hasBuyer: true,
    buyer: buyer ?? PLACEHOLDER_BUYER,
    status: 'approved',
    isActive: true,
  };
}

/**
 * Returns the buyer for the current visitor.
 * Kept for compatibility with pages that consume `buyer.id`; it never
 * redirects, so buyer pages are accessible without authentication.
 */
export async function requireBuyer(): Promise<any> {
  const status = await getBuyerStatus();

  return status.buyer;
}
