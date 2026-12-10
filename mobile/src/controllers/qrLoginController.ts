import { QR_LOGIN_PAGE_PATH_PREFIX } from '../constants/qrLogin';
import { PUBLIC_APP_ORIGIN } from '../constants/appConfig';
import { apiFetch, apiUrl, setAuthToken } from '../services/apiClient';

export interface QrLoginSessionHandle {
  qrId: string;
  deviceSecret: string;
  expiresInSeconds: number;
  approvalUrl: string;
}

export type QrPollOutcome = 'pending' | 'expired' | 'approved';

export const qrLoginController = {
  async createSession(): Promise<QrLoginSessionHandle | null> {
    const response = await fetch(apiUrl('/auth/qr/create'), { method: 'POST' }).catch(() => null);
    if (!response?.ok) return null;
    const payload = await response.json();
    return {
      qrId: payload.qr_id,
      deviceSecret: payload.device_secret,
      expiresInSeconds: payload.expires_in,
      approvalUrl: `${PUBLIC_APP_ORIGIN}${QR_LOGIN_PAGE_PATH_PREFIX}${payload.qr_id}`,
    };
  },

  async pollSession(handle: QrLoginSessionHandle): Promise<QrPollOutcome> {
    const response = await fetch(
      apiUrl(
        `/auth/qr/status?qr_id=${encodeURIComponent(handle.qrId)}&device_secret=${encodeURIComponent(handle.deviceSecret)}`,
      ),
    ).catch(() => null);
    if (!response?.ok) return 'pending';
    const payload = await response.json();
    if (payload.status === 'approved' && payload.token) {
      setAuthToken(payload.token);
      return 'approved';
    }
    return payload.status === 'expired' ? 'expired' : 'pending';
  },

  async fetchSessionValidity(qrId: string): Promise<'pending' | 'expired'> {
    const response = await fetch(apiUrl(`/auth/qr/info?qr_id=${encodeURIComponent(qrId)}`)).catch(() => null);
    if (!response?.ok) return 'expired';
    const payload = await response.json();
    return payload.status === 'pending' ? 'pending' : 'expired';
  },

  async approveSession(qrId: string): Promise<boolean> {
    const response = await apiFetch('/auth/qr/approve', { method: 'POST', body: { qr_id: qrId } }).catch(() => null);
    return Boolean(response?.ok);
  },
};

// Base64 decode sem depender de atob (Hermes não o expõe em todas as versões)
function base64Decode(input: string): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  let output = '';
  let buffer = 0;
  let bitsCollected = 0;
  for (const char of input.replace(/=+$/, '')) {
    const value = alphabet.indexOf(char);
    if (value < 0) continue;
    buffer = (buffer << 6) | value;
    bitsCollected += 6;
    if (bitsCollected >= 8) {
      bitsCollected -= 8;
      output += String.fromCharCode((buffer >> bitsCollected) & 0xff);
    }
  }
  // decodifica UTF-8
  try {
    return decodeURIComponent(
      output
        .split('')
        .map((c) => '%' + c.charCodeAt(0).toString(16).padStart(2, '0'))
        .join(''),
    );
  } catch {
    return output;
  }
}

export function decodeUsernameFromStoredToken(token: string | null): string | null {
  if (!token) return null;
  try {
    const payloadSegment = token.split('.')[1];
    const decoded = JSON.parse(base64Decode(payloadSegment.replace(/-/g, '+').replace(/_/g, '/')));
    return decoded.username || null;
  } catch {
    return null;
  }
}
