import { requireBuyer } from '@/lib/middleware/buyer-auth';
import { getPayload } from 'payload';
import config from '@payload-config';
import { notFound } from 'next/navigation';
import { InquiryDetailClient } from './InquiryDetailClient';

export default async function InquiryDetailPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  await requireBuyer();
  const { id } = await params;
  const payload = await getPayload({ config });

  try {
    const inquiry = await payload.findByID({
      collection: 'inquiries',
      id,
      depth: 2,
    });

    return <InquiryDetailClient inquiry={inquiry} />;
  } catch (error) {
    notFound();
  }
}
