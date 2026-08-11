import { requireBuyer } from '@/lib/middleware/buyer-auth';
import { getPayload } from 'payload';
import config from '@payload-config';
import { notFound } from 'next/navigation';
import { QuoteDetailClient } from './QuoteDetailClient';

export default async function QuoteDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireBuyer();
  const { id } = await params;
  const payload = await getPayload({ config });

  try {
    const quote = await payload.findByID({
      collection: 'quotes',
      id,
      depth: 2,
    });

    return <QuoteDetailClient quote={quote} />;
  } catch (error) {
    notFound();
  }
}
