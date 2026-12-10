import QrApprovalScreen from '@/components/login/QrApprovalScreen';

export default async function QrApprovalPage({ params }: { params: Promise<{ qrId: string }> }) {
  const { qrId } = await params;
  return <QrApprovalScreen qrId={qrId} />;
}
