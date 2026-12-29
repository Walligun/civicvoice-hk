/**
 * Official Twilio Webhook HMAC-SHA1 Request Signature Verifier (v3.0)
 * Implements Twilio's exact webhook security specification:
 *  1. Start with the full webhook URL (protocol + host + path + query string).
 *  2. For application/x-www-form-urlencoded POST requests, sort all POST parameter
 *     keys alphabetically (ASCII / code-point order) and append key + value (no delimiters).
 *  3. Compute Base64-encoded HMAC-SHA1 digest using TWILIO_AUTH_TOKEN.
 *  4. Compare against X-Twilio-Signature header in constant time via crypto.timingSafeEqual.
 */
import crypto from 'node:crypto';

/**
 * Parses an application/x-www-form-urlencoded body into a key-value dictionary.
 * Supports multi-value keys as sorted arrays if repeated.
 */
export function parseFormUrlEncodedBody(rawBody = '') {
  const raw = String(rawBody || '').trim();
  if (!raw) return {};
  const searchParams = new URLSearchParams(raw);
  const params = {};
  for (const [key, value] of searchParams.entries()) {
    if (Object.prototype.hasOwnProperty.call(params, key)) {
      if (Array.isArray(params[key])) {
        params[key].push(value);
      } else {
        params[key] = [params[key], value];
      }
    } else {
      params[key] = value;
    }
  }
  return params;
}

/**
 * Reconstructs the exact full webhook URL that Twilio signed, honoring
 * PUBLIC_BASE_URL or reverse-proxy X-Forwarded-Proto / X-Forwarded-Host headers.
 */
export function reconstructWebhookUrl(req, { publicBaseUrl = '' } = {}) {
  const reqUrl = req?.url || '/';
  if (publicBaseUrl && String(publicBaseUrl).trim()) {
    return `${String(publicBaseUrl).trim().replace(/\/$/, '')}${reqUrl}`;
  }
  const forwardedProto = String(req?.headers?.['x-forwarded-proto'] || '').split(',')[0].trim();
  const proto = forwardedProto || 'http';
  const forwardedHost = String(req?.headers?.['x-forwarded-host'] || '').split(',')[0].trim();
  const host = forwardedHost || req?.headers?.host || 'localhost';
  return `${proto}://${host}${reqUrl}`;
}

/**
 * Builds the canonical Twilio signature payload string (`fullUrl + sortedPOSTParamKeyValues`)
 * and returns the Base64-encoded HMAC-SHA1 signature.
 */
export function computeTwilioSignature({ authToken, url, params = {} }) {
  if (!authToken) {
    throw new Error('authToken is required to compute Twilio HMAC-SHA1 signature');
  }
  let dataToSign = String(url || '');
  if (params && typeof params === 'object') {
    const sortedKeys = Object.keys(params).sort();
    for (const key of sortedKeys) {
      const val = params[key];
      if (Array.isArray(val)) {
        // Twilio spec: duplicate keys have their distinct/sorted values appended per key
        const sortedVals = [...val].map((v) => String(v ?? '')).sort();
        for (const item of sortedVals) {
          dataToSign += key + item;
        }
      } else {
        dataToSign += key + String(val ?? '');
      }
    }
  }
  return crypto.createHmac('sha1', String(authToken)).update(dataToSign, 'utf8').digest('base64');
}

/**
 * Verifies an incoming X-Twilio-Signature header using constant-time crypto.timingSafeEqual.
 */
export function verifyTwilioSignature({ authToken, signature, url, params = {} }) {
  if (!authToken || !String(authToken).trim()) {
    return { valid: false, reason: 'TWILIO_AUTH_TOKEN is not configured' };
  }
  const provided = String(signature || '').trim();
  if (!provided) {
    return { valid: false, reason: 'Missing X-Twilio-Signature header' };
  }

  const expected = computeTwilioSignature({ authToken, url, params });
  const expectedBuf = Buffer.from(expected, 'utf8');
  const providedBuf = Buffer.from(provided, 'utf8');

  if (providedBuf.length !== expectedBuf.length) {
    // Perform dummy constant-time compare to avoid length-branch timing side-channel
    crypto.timingSafeEqual(expectedBuf, expectedBuf);
    return { valid: false, reason: 'Invalid X-Twilio-Signature HMAC-SHA1 digest' };
  }

  const match = crypto.timingSafeEqual(expectedBuf, providedBuf);
  return {
    valid: match,
    reason: match ? null : 'Invalid X-Twilio-Signature HMAC-SHA1 digest',
  };
}

export function getSignatureVerificationStatus(authToken = process.env.TWILIO_AUTH_TOKEN) {
  return authToken && String(authToken).trim() ? 'enforced_hmac_sha1' : 'demo_bypass_no_auth_token';
}

/**
 * Middleware-style verifier for /twiml webhook requests:
 *  - Enforces HMAC-SHA1 whenever authToken is configured (returns 403 on missing/tampered signature).
 *  - Gracefully bypasses in local unauthenticated demo mode when TWILIO_AUTH_TOKEN is unset.
 */
export function validateIncomingTwilioWebhook({
  req,
  rawBody = '',
  authToken = process.env.TWILIO_AUTH_TOKEN,
  publicBaseUrl = process.env.PUBLIC_BASE_URL,
} = {}) {
  const method = String(req?.method || 'GET').toUpperCase();
  const contentType = String(req?.headers?.['content-type'] || '').toLowerCase();
  const isFormPost =
    method === 'POST' && (!contentType || contentType.includes('application/x-www-form-urlencoded'));
  const params = isFormPost ? parseFormUrlEncodedBody(rawBody) : {};
  const fullUrl = reconstructWebhookUrl(req, { publicBaseUrl });
  const mode = getSignatureVerificationStatus(authToken);

  if (mode === 'demo_bypass_no_auth_token') {
    return {
      allowed: true,
      statusCode: 200,
      mode,
      fullUrl,
      params,
      reason: null,
    };
  }

  const signatureHeader = req?.headers?.['x-twilio-signature'];
  const check = verifyTwilioSignature({
    authToken,
    signature: signatureHeader,
    url: fullUrl,
    params,
  });

  return {
    allowed: check.valid,
    statusCode: check.valid ? 200 : 403,
    mode,
    fullUrl,
    params,
    reason: check.reason,
  };
}
