import crypto from 'crypto';
import { BANDWIDTH_PROBE_BYTES } from '@/constants/serverConfig';

export const dynamic = 'force-dynamic';

// Probe de banda — payload incompressível para o client medir Mbps reais
const globalForProbe = globalThis as unknown as { bandwidthProbePayload?: Buffer };

function getProbePayload(): Buffer {
  if (!globalForProbe.bandwidthProbePayload) {
    globalForProbe.bandwidthProbePayload = crypto.randomBytes(BANDWIDTH_PROBE_BYTES);
  }
  return globalForProbe.bandwidthProbePayload;
}

export async function GET() {
  return new Response(new Uint8Array(getProbePayload()), {
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/octet-stream',
    },
  });
}
