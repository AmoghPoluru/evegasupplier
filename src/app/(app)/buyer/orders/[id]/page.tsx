import { requireBuyer } from '@/lib/middleware/buyer-auth';
import { getPayload } from 'payload';
import config from '@payload-config';
import { notFound } from 'next/navigation';
import { OrderDetailClient } from './OrderDetailClient';

export default async function OrderDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireBuyer();
  const { id } = await params;
  const payload = await getPayload({ config });

  try {
    const order = await payload.findByID({
      collection: 'orders',
      id,
      depth: 2,
    });

    return <OrderDetailClient order={order} />;
  } catch (error) {
    notFound();
  }
}
